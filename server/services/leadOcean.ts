import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { cleanCorporateDomain } from '../../shared/emailPermutations.ts';

function sanitizeText(val: unknown): string {
  if (typeof val !== 'string') return '';
  return typeof (val as any).toWellFormed === 'function'
    ? (val as any).toWellFormed().replace(/\0/g, '').trim()
    : val.replace(/\0/g, '').trim();
}

function pgSafe(obj: any): any {
  if (typeof obj === 'string') return sanitizeText(obj);
  if (Array.isArray(obj)) return obj.map(pgSafe);
  if (obj && typeof obj === 'object') {
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(obj)) out[k] = pgSafe(v);
    return out;
  }
  return obj;
}

export function matchMaskedPerson(existing: any, candidates: any[]): any | null {
  if (!existing || !Array.isArray(candidates) || candidates.length === 0) return null;
  const existFirst = (existing.first_name || existing.full_name?.split(' ')[0] || '').toLowerCase().trim();
  const existLast = (existing.last_name || existing.full_name?.split(' ').slice(1).join(' ') || '').toLowerCase().trim();
  const existTitle = (existing.title || '').toLowerCase().trim();

  const lastPrefix = existLast.replace(/\*+.*$/, '').toLowerCase();
  const lastSuffix = existLast.includes('*') ? (existLast.split('*').pop() || '').toLowerCase() : '';

  if (existFirst && lastPrefix.length >= 2) {
    const match = candidates.find((c) => {
      const cFirst = (c.profile_data?.profile_first_name || '').toLowerCase();
      const cLast = (c.profile_data?.profile_last_name || '').toLowerCase();
      if (cFirst !== existFirst) return false;
      if (!cLast.startsWith(lastPrefix)) return false;
      if (lastSuffix && !cLast.endsWith(lastSuffix)) return false;
      return true;
    });
    if (match) return match;
  }

  if (existFirst && existTitle) {
    const match = candidates.find((c) => {
      const cFirst = (c.profile_data?.profile_first_name || '').toLowerCase();
      if (cFirst !== existFirst) return false;
      const cHeadline = (c.profile_data?.profile_headline || '').toLowerCase();
      const cTitle = (c.contact_data?.contact_current_experiences?.[0]?.job_title || '').toLowerCase();
      return (
        (cHeadline && (existTitle.includes(cHeadline) || cHeadline.includes(existTitle))) ||
        (cTitle && (existTitle.includes(cTitle) || cTitle.includes(existTitle)))
      );
    });
    if (match) return match;
  }

  if (existFirst) {
    const matchingFirst = candidates.filter(
      (c) => (c.profile_data?.profile_first_name || '').toLowerCase() === existFirst
    );
    if (matchingFirst.length === 1) return matchingFirst[0];
  }

  return null;
}

async function fetchLeadOceanSearch(
  apiKey: string,
  filter: Record<string, any>,
  maxRecords = 1000
): Promise<any[]> {
  const results: any[] = [];
  let cursor: string | undefined;
  const maxPages = Math.ceil(maxRecords / 100);

  for (let page = 0; page < maxPages; page++) {
    const payload: Record<string, any> = { ...filter, limit: 100 };
    if (cursor) payload.cursor = cursor;

    const res = await fetch('https://api.leadocean.io/v1/people/search', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(payload)
    });
    if (!res.ok) break;
    const json = (await res.json()) as any;
    const records = Array.isArray(json.data) ? json.data : [];
    results.push(...records);
    if (!json.meta?.nextCursor || records.length === 0 || results.length >= maxRecords) break;
    cursor = json.meta.nextCursor;
  }

  return results;
}

/**
 * Fetches & persists company roster via LeadOcean with 4 anti-double-spend locks:
 * 1. Skip if contacts_scanned_at set with contacts_count > 0
 * 2. Skip if contacts_count === 0 and < 7 days elapsed (cooldown)
 * 3. Skip if people table already has rows for this company
 * 4. Skip if api_credit_ledger already logged company_roster_scan (respecting 7-day cooldown if 0)
 */
export async function scanCompanyRosterServer(
  companyId: string,
  options: { clientId?: string | null; forceRefresh?: boolean } = {}
): Promise<{ success: boolean; totalFound: number; contactsSaved: number; skipped?: boolean; reason?: string }> {
  const apiKey = getServerEnv().LEADOCEAN_API_KEY;
  if (!apiKey) {
    return { success: false, totalFound: 0, contactsSaved: 0, reason: 'LEADOCEAN_API_KEY not configured' };
  }

  const supabase = getServiceSupabase();
  const { data: comp } = await supabase
    .from('master_companies')
    .select('id, name, domain, linkedin_url, contacts_scanned_at, contacts_count')
    .eq('id', companyId)
    .maybeSingle();

  if (!comp) {
    return { success: false, totalFound: 0, contactsSaved: 0, reason: 'Company not found' };
  }

  const domain = cleanCorporateDomain(comp.domain || '', true);

  if (!options.forceRefresh) {
    // Lock 1: contacts_scanned_at + 7-day cooldown
    if (comp.contacts_scanned_at) {
      const existingCount = comp.contacts_count || 0;
      const daysSince = (Date.now() - new Date(comp.contacts_scanned_at).getTime()) / 86_400_000;
      if (existingCount > 0) {
        return { success: true, totalFound: existingCount, contactsSaved: 0, skipped: true, reason: 'already_scanned' };
      }
      if (daysSince < 7) {
        return { success: true, totalFound: 0, contactsSaved: 0, skipped: true, reason: 'zero_contact_cooldown' };
      }
    }

    // Lock 2: Existing people rows
    const { count: existingPeopleCount } = await supabase
      .from('people')
      .select('id', { count: 'exact', head: true })
      .eq('company_id', comp.id);

    if (existingPeopleCount && existingPeopleCount > 0) {
      await supabase
        .from('master_companies')
        .update({ contacts_scanned_at: new Date().toISOString(), contacts_count: existingPeopleCount })
        .eq('id', comp.id);
      return { success: true, totalFound: existingPeopleCount, contactsSaved: 0, skipped: true, reason: 'db_cached' };
    }

    // Lock 3: Ledger receipt
    const { data: receipt } = await supabase
      .from('api_credit_ledger')
      .select('id, created_at')
      .eq('company_id', comp.id)
      .eq('operation', 'company_roster_scan')
      .order('created_at', { ascending: false })
      .limit(1);

    if (receipt && receipt.length > 0) {
      const daysSince = (Date.now() - new Date(receipt[0].created_at).getTime()) / 86_400_000;
      if ((comp.contacts_count || 0) > 0 || daysSince < 7) {
        return { success: true, totalFound: comp.contacts_count || 0, contactsSaved: 0, skipped: true, reason: 'ledger_cached' };
      }
    }
  }

  // Lock 4: Stamp claim timestamp
  await supabase
    .from('master_companies')
    .update({ contacts_scanned_at: new Date().toISOString() })
    .eq('id', comp.id);

  let loPeople: any[] = [];
  if (domain) {
    loPeople = await fetchLeadOceanSearch(apiKey, { domain: [domain] });
  }
  if (loPeople.length === 0 && comp.linkedin_url && !comp.linkedin_url.includes('unknown-')) {
    const cleanLi = comp.linkedin_url.replace(/\/+$/, '');
    loPeople = await fetchLeadOceanSearch(apiKey, { companyLinkedin: [cleanLi] });
  }

  if (loPeople.length === 0) {
    await supabase
      .from('master_companies')
      .update({ contacts_scanned_at: new Date().toISOString(), contacts_count: 0 })
      .eq('id', comp.id);
    return { success: true, totalFound: 0, contactsSaved: 0 };
  }

  // Fetch existing people for deduplication & masked-name healing
  const { data: existingPeople } = await supabase
    .from('people')
    .select('id, full_name, first_name, last_name, title, linkedin_url, leadocean_id')
    .eq('company_id', comp.id);

  const existingUrls = new Set(
    (existingPeople || []).map((p) => (p.linkedin_url || '').toLowerCase().replace(/\/+$/, '')).filter(Boolean)
  );
  const existingLoIds = new Set((existingPeople || []).map((p) => p.leadocean_id).filter(Boolean));
  const maskedRows = (existingPeople || []).filter((p) => (p.full_name || '').includes('*') || (p.last_name || '').includes('*'));

  // Heal masked contacts first
  for (const masked of maskedRows) {
    const matched = matchMaskedPerson(masked, loPeople);
    if (!matched) continue;
    const prof = matched.profile_data || {};
    const contact = matched.contact_data || {};
    const primaryExp = contact.contact_current_experiences?.[0] || {};
    const personId = matched.meta?.source_ids?.person_id ? String(matched.meta.source_ids.person_id) : null;
    await supabase
      .from('people')
      .update(
        pgSafe({
          full_name: prof.profile_full_name || `${prof.profile_first_name || ''} ${prof.profile_last_name || ''}`.trim(),
          first_name: prof.profile_first_name || null,
          last_name: prof.profile_last_name || null,
          title: primaryExp.job_title || prof.profile_headline || masked.title,
          linkedin_url: prof.profile_url || masked.linkedin_url,
          leadocean_id: personId || masked.leadocean_id,
          raw_data: matched
        })
      )
      .eq('id', masked.id);
    if (prof.profile_url) existingUrls.add(prof.profile_url.toLowerCase().replace(/\/+$/, ''));
    if (personId) existingLoIds.add(personId);
  }

  const rowsToInsert: any[] = [];
  for (const raw of loPeople) {
    const prof = raw.profile_data || {};
    const contact = raw.contact_data || {};
    const primaryExp = contact.contact_current_experiences?.[0] || {};
    const personId = raw.meta?.source_ids?.person_id ? String(raw.meta.source_ids.person_id) : null;
    const liUrl = (prof.profile_url || '').toLowerCase().replace(/\/+$/, '');
    if (liUrl && existingUrls.has(liUrl)) continue;
    if (personId && existingLoIds.has(personId)) continue;

    const firstName = prof.profile_first_name || '';
    const lastName = prof.profile_last_name || '';
    const fullName = prof.profile_full_name || `${firstName} ${lastName}`.trim() || 'Team Member';
    const title = primaryExp.job_title || prof.profile_headline || 'Decision Maker';
    const city = prof.profile_address?.city || '';
    const state = prof.profile_address?.state || '';
    const country = prof.profile_address?.country_code || '';
    const loc = [city, state, country].filter(Boolean).join(', ') || null;

    rowsToInsert.push(
      pgSafe({
        company_id: comp.id,
        leadocean_id: personId,
        ai_ark_id: personId ? `lo_${personId}` : null,
        full_name: fullName,
        first_name: firstName || null,
        last_name: lastName || null,
        title,
        department: primaryExp.company_industry || 'General',
        seniority: primaryExp.job_seniority?.job_level || 'member',
        work_email: null,
        email_status: 'unverified',
        linkedin_url: prof.profile_url || null,
        location: loc,
        has_mobile: Boolean(contact.has_phone),
        raw_data: raw
      })
    );
  }

  for (let i = 0; i < rowsToInsert.length; i += 100) {
    await supabase.from('people').insert(rowsToInsert.slice(i, i + 100));
  }

  const totalCount = (existingPeople?.length || 0) + rowsToInsert.length;
  await supabase
    .from('master_companies')
    .update({ contacts_scanned_at: new Date().toISOString(), contacts_count: totalCount })
    .eq('id', comp.id);

  await supabase.from('api_credit_ledger').insert({
    client_id: options.clientId || null,
    provider: 'leadocean',
    operation: 'company_roster_scan',
    credits_used: 1,
    cost_usd: 0,
    target_name: comp.name || domain,
    target_domain: domain || null,
    company_id: comp.id,
    status: 'success'
  });

  return { success: true, totalFound: totalCount, contactsSaved: rowsToInsert.length };
}

export async function enrichSinglePersonLeadOcean(
  personDbId: string,
  clientId: string | null
): Promise<{ success: boolean; person?: any; error?: string; cached?: boolean }> {
  const apiKey = getServerEnv().LEADOCEAN_API_KEY;
  if (!apiKey) return { success: false, error: 'LEADOCEAN_API_KEY not configured' };

  const supabase = getServiceSupabase();
  const { data: person, error } = await supabase
    .from('people')
    .select('*, master_companies(name, domain)')
    .eq('id', personDbId)
    .maybeSingle();

  if (error || !person) return { success: false, error: 'Person not found' };

  const rawData = person.raw_data || {};
  const loPersonId =
    person.leadocean_id ||
    rawData?.meta?.source_ids?.person_id ||
    (typeof person.ai_ark_id === 'string' && person.ai_ark_id.startsWith('lo_')
      ? person.ai_ark_id.slice(3)
      : null);

  const payload: Record<string, any> = { reveal_email: true };
  if (loPersonId) {
    payload.person_id = loPersonId;
  } else if (person.linkedin_url) {
    payload.linkedin_url = person.linkedin_url;
  } else {
    return { success: false, error: 'Person lacks LeadOcean ID and LinkedIn URL' };
  }

  let res = await fetch('https://api.leadocean.io/v1/people/enrich', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
    body: JSON.stringify(payload)
  });

  if (!res.ok && res.status === 404) {
    if (payload.person_id && person.linkedin_url) {
      res = await fetch('https://api.leadocean.io/v1/people/enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ linkedin_url: person.linkedin_url, reveal_email: true })
      });
    } else if (payload.linkedin_url && loPersonId) {
      res = await fetch('https://api.leadocean.io/v1/people/enrich', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ person_id: loPersonId, reveal_email: true })
      });
    }
  }

  if (!res.ok) {
    const errText = await res.text();
    return { success: false, error: `LeadOcean enrich failed (${res.status}): ${errText.slice(0, 200)}` };
  }

  const json = (await res.json()) as any;
  const enriched = json.data || json;
  const contact = enriched.contact_data || {};
  const prof = enriched.profile_data || {};

  // LeadOcean returns contact_emails[] and contact_phones[]
  const contactEmails: any[] = Array.isArray(contact.contact_emails)
    ? contact.contact_emails
    : Array.isArray(contact.emails)
    ? contact.emails
    : [];
  const bestEmailObj =
    contactEmails.find((e: any) => e?.type === 'work' && (e?.status === 'verified' || e?.status === 'catch_all')) ||
    contactEmails.find((e: any) => e?.status === 'verified' || e?.status === 'catch_all') ||
    contactEmails.find((e: any) => e?.type === 'work' && e?.email) ||
    contactEmails.find((e: any) => e?.email);

  const workEmail =
    bestEmailObj?.email ||
    contact.work_email ||
    person.work_email ||
    null;

  const emailStatus = workEmail
    ? bestEmailObj?.status === 'catch_all'
      ? 'catch_all'
      : 'verified'
    : person.email_status || 'not_found';

  const contactPhones: any[] = Array.isArray(contact.contact_phones)
    ? contact.contact_phones
    : Array.isArray(contact.phones)
    ? contact.phones
    : [];
  const phone =
    contactPhones.find((p: any) => p?.phone || p?.number)?.phone ||
    contactPhones.find((p: any) => p?.number)?.number ||
    contact.mobile_phone ||
    contact.phone ||
    person.phone ||
    null;

  const updatedRaw = {
    ...rawData,
    ...enriched,
    linkedin_posts: rawData.linkedin_posts
  };

  const primaryExp = contact.contact_current_experiences?.[0] || {};
  const updateFields = pgSafe({
    full_name: prof.profile_full_name || person.full_name,
    first_name: prof.profile_first_name || person.first_name,
    last_name: prof.profile_last_name || person.last_name,
    title: primaryExp.job_title || prof.profile_headline || person.title,
    linkedin_url: prof.profile_url || person.linkedin_url,
    work_email: workEmail,
    email_status: emailStatus,
    phone,
    has_mobile: Boolean(phone || contact.has_phone || person.has_mobile),
    leadocean_id: loPersonId || enriched?.meta?.source_ids?.person_id || person.leadocean_id,
    raw_data: updatedRaw
  });

  const { data: updatedPerson } = await supabase
    .from('people')
    .update(updateFields)
    .eq('id', person.id)
    .select('*, master_companies(name, domain)')
    .single();

  await supabase.from('api_credit_ledger').insert({
    client_id: clientId,
    provider: 'leadocean',
    operation: 'contact_unlock',
    credits_used: 1,
    cost_usd: 0.05,
    target_name: person.full_name,
    target_email: workEmail,
    target_domain: person.master_companies?.domain || null,
    person_id: person.id,
    company_id: person.company_id,
    status: 'success'
  });

  const hydratedPerson = updatedPerson
    ? {
        ...updatedPerson,
        company_name: updatedPerson.master_companies?.name || person.master_companies?.name,
        company_domain: updatedPerson.master_companies?.domain || person.master_companies?.domain
      }
    : undefined;

  return { success: true, person: hydratedPerson };
}

export async function unlockPersonMobileLeadOcean(
  personDbId: string,
  clientId: string | null
): Promise<{ success: boolean; phone?: string; error?: string }> {
  const apiKey = getServerEnv().LEADOCEAN_API_KEY;
  if (!apiKey) return { success: false, error: 'LEADOCEAN_API_KEY not configured' };

  const supabase = getServiceSupabase();
  const { data: person } = await supabase
    .from('people')
    .select('id, full_name, linkedin_url, phone, raw_data, master_companies(domain)')
    .eq('id', personDbId)
    .maybeSingle();

  if (!person) return { success: false, error: 'Person not found' };
  if (person.phone) return { success: true, phone: person.phone };

  const liUrl = (person.linkedin_url || person.raw_data?.profile_data?.profile_url || '').trim();
  if (!liUrl) {
    const enrichRes = await enrichSinglePersonLeadOcean(personDbId, clientId);
    if (enrichRes.person?.phone) return { success: true, phone: enrichRes.person.phone };
    return { success: false, error: 'No LinkedIn URL or mobile number available' };
  }

  const res = await fetch(
    `https://api.leadocean.io/v2/people/phone?linkedin_url=${encodeURIComponent(liUrl)}`,
    { headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey } }
  );
  if (!res.ok) {
    return { success: false, error: `LeadOcean mobile HTTP ${res.status}` };
  }

  const json = (await res.json()) as any;
  const phone =
    json.data?.best?.phone ||
    (Array.isArray(json.data?.phones) && json.data.phones.length > 0 ? json.data.phones[0].phone : null);

  if (!phone) {
    return { success: false, error: 'No direct phone number found in LeadOcean' };
  }

  await supabase.from('people').update({ phone, has_mobile: true }).eq('id', personDbId);
  await supabase.from('api_credit_ledger').insert({
    client_id: clientId,
    provider: 'leadocean',
    operation: 'contact_unlock_mobile',
    credits_used: 1,
    cost_usd: 0,
    target_name: person.full_name,
    target_domain: (person as any).master_companies?.domain || null,
    person_id: personDbId,
    status: 'success'
  });

  return { success: true, phone };
}
