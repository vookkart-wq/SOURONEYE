import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { cleanCorporateDomain } from '../../shared/emailPermutations.ts';
import { isCurrentCompanyEmail, pickBestCurrentLeadOceanEmail } from '../../shared/emailDomain.ts';
import { isRealFullDossier } from '../../shared/dossierParser.ts';
import { standardizeTitle } from '../../shared/hiringTeamHeuristics.ts';
import type { IngestionSettings } from '../../shared/types.ts';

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

function normalizePersonName(name?: string | null): string {
  if (!name) return '';
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function classifySeniorityBucket(jobLevel?: string | null, title?: string | null): string {
  const lvl = (jobLevel || '').toLowerCase().replace(/[\s-]+/g, '_').trim();
  const t = (title || '').toLowerCase();

  if (/\b(intern|internship|trainee|co-op|coop|apprentice|fellow)\b/.test(t) || lvl === 'intern') return 'intern';
  if (/\b(entry|junior|jr\.|graduate|associate)\b/.test(t) || lvl === 'entry' || lvl === 'entry_level') return 'entry';
  if (/\b(co-?founder|founder)\b/.test(t) || lvl === 'founder') return 'founder';
  if (/\b(owner|proprietor)\b/.test(t) || lvl === 'owner') return 'owner';
  if (/\b(managing partner|general partner|partner)\b/.test(t) || lvl === 'partner') return 'partner';
  if (
    /\b(ceo|cto|cfo|coo|cro|cmo|cpo|chro|cio|ciso|chief\s+\w+\s+officer)\b/.test(t) ||
    lvl === 'c_suite' ||
    lvl === 'cxo' ||
    lvl === 'c-level'
  ) {
    return 'c_suite';
  }
  if (/\b(vp|vice president|svp|evp)\b/.test(t) || lvl === 'vp') return 'vp';
  if (/\b(head of|department head)\b/.test(t) || lvl === 'head') return 'head';
  if (/\b(director)\b/.test(t) || lvl === 'director') return 'director';
  if (/\b(manager|lead|supervisor)\b/.test(t) || lvl === 'manager') return 'manager';
  if (/\b(senior|sr\.|staff|principal)\b/.test(t) || lvl === 'senior') return 'senior';
  if (lvl === 'mid' || lvl === 'mid_level') return 'mid_level';
  return lvl || 'member';
}

function matchesIngestionSeniority(
  jobLevel: string | null | undefined,
  title: string | null | undefined,
  settings?: IngestionSettings | null
): boolean {
  if (!settings) return true;
  const include = (settings.includeSeniorities || []).map((s) => s.toLowerCase().trim()).filter(Boolean);
  const exclude = (settings.excludeSeniorities || []).map((s) => s.toLowerCase().trim()).filter(Boolean);
  const mode =
    settings.filterMode ||
    (include.length > 0 ? 'include' : exclude.length > 0 ? 'exclude' : 'none');

  if (mode === 'none') return true;

  const bucket = classifySeniorityBucket(jobLevel, title);
  const rawLvl = (jobLevel || '').toLowerCase().replace(/[\s-]+/g, '_').trim();

  if (mode === 'include' && include.length > 0) {
    return include.includes(bucket) || (rawLvl ? include.includes(rawLvl) : false);
  }
  if (mode === 'exclude' && exclude.length > 0) {
    return !exclude.includes(bucket) && (!rawLvl || !exclude.includes(rawLvl));
  }
  return true;
}

function findLeadOceanPersonMatch(existing: any, candidates: any[]): any | null {
  if (!existing || !Array.isArray(candidates) || candidates.length === 0) return null;
  const existFirst = (existing.first_name || existing.full_name?.split(' ')[0] || '').toLowerCase().trim();
  const existLast = (existing.last_name || existing.full_name?.split(' ').slice(1).join(' ') || '').toLowerCase().trim();
  const existTitle = (existing.title || '').toLowerCase().trim();

  if (existFirst && existLast) {
    const match = candidates.find((c) => {
      const cFirst = (c.profile_data?.profile_first_name || '').toLowerCase();
      const cLast = (c.profile_data?.profile_last_name || '').toLowerCase();
      return cFirst === existFirst && cLast === existLast;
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

  return null;
}

let leadOceanRateLimitUntil = 0;

interface LeadOceanSearchResult {
  records: any[];
  failed: boolean;
  rateLimited: boolean;
  status?: number;
  error?: string;
}

async function fetchLeadOceanSearch(
  apiKey: string,
  filter: Record<string, any>,
  maxRecords = 1000
): Promise<LeadOceanSearchResult> {
  const capped = Math.min(1000, Math.max(1, maxRecords));
  const results: any[] = [];
  let cursor: string | undefined;
  const maxPages = Math.ceil(capped / 100);

  for (let page = 0; page < maxPages; page++) {
    const remaining = capped - results.length;
    if (remaining <= 0) break;
    const payload: Record<string, any> = { ...filter, limit: Math.min(100, remaining) };
    if (cursor) payload.cursor = cursor;

    let res: Response;
    try {
      res = await fetch('https://api.leadocean.io/v1/people/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        signal: AbortSignal.timeout(30_000),
        body: JSON.stringify(payload)
      });
    } catch (err: any) {
      return {
        records: results.slice(0, capped),
        failed: true,
        rateLimited: false,
        error: err?.message || 'LeadOcean network/timeout error'
      };
    }

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      if (res.status === 429) {
        leadOceanRateLimitUntil = Date.now() + 5 * 60_000;
        console.warn(`[LeadOcean] Rate limited (HTTP 429) — pausing roster scans for 5m: ${errText.slice(0, 140)}`);
        return {
          records: results.slice(0, capped),
          failed: true,
          rateLimited: true,
          status: 429,
          error: 'LeadOcean rate limited (HTTP 429)'
        };
      }
      if (res.status >= 500 || res.status === 408 || res.status === 401 || res.status === 403) {
        console.warn(`[LeadOcean] Search failed (HTTP ${res.status}): ${errText.slice(0, 140)}`);
        return {
          records: results.slice(0, capped),
          failed: true,
          rateLimited: false,
          status: res.status,
          error: `LeadOcean HTTP ${res.status}`
        };
      }
      // Genuine 404/400 (no data) — not a transient limit
      break;
    }

    const json = (await res.json().catch(() => null)) as any;
    if (!json || json.status === 'error') {
      return {
        records: results.slice(0, capped),
        failed: true,
        rateLimited: false,
        error: json?.error || json?.message || 'LeadOcean invalid JSON response'
      };
    }
    const records = Array.isArray(json.data) ? json.data : [];
    results.push(...records);
    if (!json.meta?.nextCursor || records.length === 0 || results.length >= capped) break;
    cursor = json.meta.nextCursor;
  }

  return { records: results.slice(0, capped), failed: false, rateLimited: false };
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
  options: { clientId?: string | null; forceRefresh?: boolean; ingestionSettings?: IngestionSettings } = {}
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

  // Resolve ingestion settings (explicit option -> client.ai_settings.ingestion_settings -> default 1000)
  let effectiveSettings = options.ingestionSettings;
  if (!effectiveSettings && options.clientId) {
    const { data: clientRow } = await supabase
      .from('clients')
      .select('ai_settings')
      .eq('id', options.clientId)
      .maybeSingle();
    if (clientRow?.ai_settings?.ingestion_settings) {
      effectiveSettings = clientRow.ai_settings.ingestion_settings as IngestionSettings;
    }
  }

  const maxContacts = Math.min(
    1000,
    Math.max(100, Number(effectiveSettings?.maxContactsPerCompany) || 1000)
  );

  // Global 5-minute pause when LeadOcean returned HTTP 429 so queued companies back off cleanly instead of triggering 7-day cooldowns
  if (!options.forceRefresh && Date.now() < leadOceanRateLimitUntil) {
    return {
      success: false,
      totalFound: 0,
      contactsSaved: 0,
      reason: 'rate_limit_cooldown'
    };
  }

  const prevScannedAt = comp.contacts_scanned_at || null;

  // Lock 4: Stamp claim timestamp
  await supabase
    .from('master_companies')
    .update({ contacts_scanned_at: new Date().toISOString() })
    .eq('id', comp.id);

  let loPeople: any[] = [];
  let searchFailed = false;
  let searchErr = '';

  if (domain) {
    const domRes = await fetchLeadOceanSearch(apiKey, { domain: [domain] }, maxContacts);
    if (domRes.failed) {
      searchFailed = true;
      searchErr = domRes.error || 'leadocean_error';
    } else {
      loPeople = domRes.records;
    }
  }
  if (
    !searchFailed &&
    loPeople.length === 0 &&
    comp.linkedin_url &&
    !comp.linkedin_url.includes('unknown-') &&
    !comp.linkedin_url.includes('pending-')
  ) {
    const cleanLi = comp.linkedin_url.replace(/\/+$/, '');
    const liRes = await fetchLeadOceanSearch(apiKey, { companyLinkedin: [cleanLi] }, maxContacts);
    if (liRes.failed) {
      searchFailed = true;
      searchErr = liRes.error || 'leadocean_error';
    } else {
      loPeople = liRes.records;
    }
  }

  // On rate limit (429), 5xx, or timeout: DO NOT stamp contacts_count=0 / 7-day cooldown!
  // Restore previous contacts_scanned_at and return success:false so worker.ts backs off 15m and retries cleanly after reset.
  if (searchFailed) {
    await supabase
      .from('master_companies')
      .update({ contacts_scanned_at: prevScannedAt })
      .eq('id', comp.id);
    return { success: false, totalFound: 0, contactsSaved: 0, reason: searchErr };
  }

  if (loPeople.length === 0) {
    await supabase
      .from('master_companies')
      .update({ contacts_scanned_at: new Date().toISOString(), contacts_count: 0 })
      .eq('id', comp.id);
    return { success: true, totalFound: 0, contactsSaved: 0 };
  }

  // Fetch existing people for deduplication
  const { data: existingPeople } = await supabase
    .from('people')
    .select('id, full_name, linkedin_url, leadocean_id')
    .eq('company_id', comp.id);

  const existingUrls = new Set(
    (existingPeople || []).map((p) => (p.linkedin_url || '').toLowerCase().replace(/\/+$/, '')).filter(Boolean)
  );
  const existingLoIds = new Set((existingPeople || []).map((p) => p.leadocean_id).filter(Boolean));
  const existingNames = new Set(
    (existingPeople || []).map((p) => normalizePersonName(p.full_name)).filter(Boolean)
  );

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
    const normName = normalizePersonName(fullName);
    if (normName && existingNames.has(normName)) continue;

    const title = primaryExp.job_title || prof.profile_headline || 'Decision Maker';
    const jobLevel = primaryExp.job_seniority?.job_level || null;
    const rawJobFunc =
      typeof primaryExp.job_functions?.[0]?.level1?.name === 'string'
        ? primaryExp.job_functions[0].level1.name.trim()
        : '';

    if (!matchesIngestionSeniority(jobLevel, title, effectiveSettings)) {
      continue;
    }

    const city = prof.profile_address?.city || '';
    const state = prof.profile_address?.state || '';
    const country = prof.profile_address?.country_code || '';
    const loc = [city, state, country].filter(Boolean).join(', ') || null;

    if (liUrl) existingUrls.add(liUrl);
    if (personId) existingLoIds.add(personId);
    if (normName) existingNames.add(normName);

    // Store compact raw_data for un-enriched roster rows (~3.5x smaller JSON) while keeping
    // full verbatim raw_data on deep profile unlocks (enrichSinglePersonLeadOcean).
    const compactRaw = {
      meta: personId ? { source_ids: { person_id: personId } } : undefined,
      profile_data: {
        ...(prof.profile_headline ? { profile_headline: prof.profile_headline } : {}),
        ...(prof.profile_is_decision_maker ? { profile_is_decision_maker: true } : {})
      },
      contact_data: {
        has_email: Boolean(contact.has_email),
        has_phone: Boolean(contact.has_phone),
        contact_current_experiences: primaryExp
          ? [
              {
                current: Boolean(primaryExp.current),
                ...(primaryExp.job_title ? { job_title: primaryExp.job_title } : {}),
                ...(primaryExp.company_name ? { company_name: primaryExp.company_name } : {}),
                ...(primaryExp.company_domain ? { company_domain: primaryExp.company_domain } : {}),
                ...(primaryExp.company_industry ? { company_industry: primaryExp.company_industry } : {}),
                ...(jobLevel ? { job_seniority: { job_level: jobLevel } } : {}),
                ...(rawJobFunc ? { job_functions: [{ level1: { name: rawJobFunc } }] } : {})
              }
            ]
          : []
      }
    };

    rowsToInsert.push(
      pgSafe({
        company_id: comp.id,
        leadocean_id: personId,
        ai_ark_id: personId ? `lo_${personId}` : null,
        full_name: fullName,
        first_name: firstName || null,
        last_name: lastName || null,
        title,
        standardized_title: standardizeTitle(title),
        department: rawJobFunc || 'General',
        seniority: jobLevel || 'member',
        work_email: null,
        email_status: 'unverified',
        linkedin_url: prof.profile_url || null,
        location: loc,
        has_mobile: Boolean(contact.has_phone),
        raw_data: compactRaw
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

export async function fetchCompanyRosterFromLeadOcean(
  companyId: string,
  options: { clientId?: string | null; forceRefresh?: boolean; ingestionSettings?: IngestionSettings } = {}
): Promise<{ success: boolean; totalFound: number; contactsSaved: number; skipped?: boolean; reason?: string }> {
  return scanCompanyRosterServer(companyId, options);
}

const inFlightUnlocks = new Map<
  string,
  Promise<{ success: boolean; person?: any; error?: string; cached?: boolean }>
>();

export async function enrichSinglePersonLeadOcean(
  personDbId: string,
  clientId: string | null,
  options: { forceRefresh?: boolean } = {}
): Promise<{ success: boolean; person?: any; error?: string; cached?: boolean }> {
  const existingInFlight = inFlightUnlocks.get(personDbId);
  if (existingInFlight) {
    return existingInFlight;
  }

  const promise = (async (): Promise<{ success: boolean; person?: any; error?: string; cached?: boolean }> => {
    const apiKey = getServerEnv().LEADOCEAN_API_KEY;
    if (!apiKey) return { success: false, error: 'LEADOCEAN_API_KEY not configured' };

    const supabase = getServiceSupabase();
    const { data: person, error } = await supabase
      .from('people')
      .select('*, master_companies(name, domain, linkedin_url)')
      .eq('id', personDbId)
      .maybeSingle();

    if (error || !person) return { success: false, error: 'Person not found' };

    const hydrateOut = (row: any) => ({
      ...row,
      company_name: row.master_companies?.name || person.master_companies?.name,
      company_domain: row.master_companies?.domain || person.master_companies?.domain,
      company_linkedin_url: row.master_companies?.linkedin_url || person.master_companies?.linkedin_url
    });

    // DB Cache Check FIRST (0 credits) — only treat as cached hit if email matches current company domain
    const cachedEmailCtx = {
      companyDomain: person.master_companies?.domain || person.raw_data?.company?.link?.domain || '',
      companyName: person.master_companies?.name || person.raw_data?.company?.summary?.name || '',
      rawData: person.raw_data
    };
    if (
      !options.forceRefresh &&
      person.work_email &&
      person.email_status === 'verified' &&
      isCurrentCompanyEmail(person.work_email, cachedEmailCtx) &&
      isRealFullDossier(person)
    ) {
      if (clientId) {
        await supabase.from('client_unlocked_people').upsert(
          {
            client_id: clientId,
            person_id: person.id,
            source: 'cache',
            cost_credits: 0,
            stage: 'new_lead',
            updated_at: new Date().toISOString()
          },
          { onConflict: 'client_id,person_id', ignoreDuplicates: true }
        );
      }

      await supabase.from('api_credit_ledger').insert({
        client_id: clientId,
        provider: 'cache',
        operation: 'cache_reveal',
        credits_used: 0,
        cost_usd: 0,
        target_name: person.full_name,
        target_email: person.work_email,
        target_domain: person.master_companies?.domain || null,
        person_id: person.id,
        company_id: person.company_id,
        status: 'cached'
      });

      return { success: true, person: hydrateOut(person), cached: true };
    }

    const rawData = person.raw_data || {};
    let loPersonId: string | null =
      person.leadocean_id ||
      rawData?.meta?.source_ids?.person_id ||
      (rawData?.profile_data?.profile_id ? String(rawData.profile_data.profile_id) : null) ||
      (typeof person.ai_ark_id === 'string' && person.ai_ark_id.startsWith('lo_')
        ? person.ai_ark_id.slice(3)
        : null);

    let effectiveLiUrl = (person.linkedin_url || rawData?.profile_data?.profile_url || '').trim();
    let matchedLeadOceanPerson: any = null;

    // If leadocean_id & linkedin_url are both missing, search LeadOcean by company identifiers
    if (!loPersonId && !effectiveLiUrl) {
      const compDomain = cleanCorporateDomain(
        person.master_companies?.domain || rawData?.company?.link?.domain || '',
        true
      );
      const compLi = (person.master_companies?.linkedin_url || '').trim();
      const compName = (person.master_companies?.name || rawData?.company?.summary?.name || '').trim();

      let searchCandidates: any[] = [];
      if (compDomain) {
        searchCandidates = (await fetchLeadOceanSearch(apiKey, { domain: [compDomain] }, 50)).records;
      }
      if (searchCandidates.length === 0 && compLi && !compLi.includes('unknown-')) {
        searchCandidates = (
          await fetchLeadOceanSearch(apiKey, { companyLinkedin: [compLi.replace(/\/+$/, '')] }, 50)
        ).records;
      }
      if (searchCandidates.length === 0 && compName.length > 3) {
        searchCandidates = (await fetchLeadOceanSearch(apiKey, { companyName: [compName] }, 30)).records;
      }

      if (searchCandidates.length > 0) {
        const matched = findLeadOceanPersonMatch(person, searchCandidates);
        if (matched) {
          matchedLeadOceanPerson = matched;
          if (!loPersonId && matched.meta?.source_ids?.person_id) {
            loPersonId = String(matched.meta.source_ids.person_id);
          } else if (!loPersonId && matched.profile_data?.profile_id) {
            loPersonId = String(matched.profile_data.profile_id);
          }
          if (!effectiveLiUrl && matched.profile_data?.profile_url) {
            effectiveLiUrl = String(matched.profile_data.profile_url).trim();
          }
        }
      }
    }

    const payload: Record<string, any> = { reveal_email: true };
    if (loPersonId) {
      payload.person_id = loPersonId;
    } else if (effectiveLiUrl) {
      payload.linkedin_url = effectiveLiUrl;
    } else {
      return { success: false, error: 'Person lacks LeadOcean ID and LinkedIn URL' };
    }

    let res = await fetch('https://api.leadocean.io/v1/people/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(payload)
    });

    if (!res.ok && res.status === 404) {
      if (payload.person_id && effectiveLiUrl) {
        res = await fetch('https://api.leadocean.io/v1/people/enrich', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
          body: JSON.stringify({ linkedin_url: effectiveLiUrl, reveal_email: true })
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

    const updatedRaw = {
      ...rawData,
      ...(matchedLeadOceanPerson || {}),
      ...enriched,
      linkedin_posts: rawData.linkedin_posts
    };

    const emailCtx = {
      companyDomain: person.master_companies?.domain || updatedRaw?.company?.link?.domain || '',
      companyName: person.master_companies?.name || updatedRaw?.company?.summary?.name || '',
      rawData: updatedRaw
    };
    const pickedEmail = pickBestCurrentLeadOceanEmail(contact, emailCtx);
    const existingIsCurrent = isCurrentCompanyEmail(person.work_email, emailCtx);

    const returnedEmail = pickedEmail.currentEmail;
    const workEmail = returnedEmail || (existingIsCurrent ? person.work_email : null) || null;

    const emailStatus = returnedEmail
      ? pickedEmail.currentStatus || 'unverified'
      : existingIsCurrent && person.work_email
      ? person.email_status || 'verified'
      : 'not_found';

    const contactPhones: any[] = Array.isArray(contact.contact_phones)
      ? contact.contact_phones
      : Array.isArray(contact.phones)
      ? contact.phones
      : [];
    const returnedPhone =
      contactPhones.find((p: any) => p?.phone || p?.number)?.phone ||
      contactPhones.find((p: any) => p?.number)?.number ||
      contact.mobile_phone ||
      contact.phone ||
      null;
    const phone = returnedPhone || person.phone || null;

    const hasContactHit = Boolean(returnedEmail || returnedPhone);

    const primaryExp = contact.contact_current_experiences?.[0] || {};
    const rawJobFunc =
      typeof primaryExp.job_functions?.[0]?.level1?.name === 'string'
        ? primaryExp.job_functions[0].level1.name.trim()
        : '';
    const resolvedFullName = prof.profile_full_name || matchedLeadOceanPerson?.profile_data?.profile_full_name || person.full_name;
    const resolvedTitle =
      primaryExp.job_title ||
      prof.profile_headline ||
      matchedLeadOceanPerson?.profile_data?.profile_headline ||
      person.title;
    const resolvedLoId =
      loPersonId ||
      (enriched?.meta?.source_ids?.person_id ? String(enriched.meta.source_ids.person_id) : null) ||
      person.leadocean_id;

    const updateFields = pgSafe({
      full_name: resolvedFullName,
      first_name: prof.profile_first_name || person.first_name,
      last_name: prof.profile_last_name || person.last_name,
      title: resolvedTitle,
      standardized_title: standardizeTitle(resolvedTitle),
      department: rawJobFunc || person.department || 'General',
      linkedin_url: prof.profile_url || effectiveLiUrl || person.linkedin_url,
      work_email: workEmail,
      email_status: emailStatus,
      phone,
      has_mobile: Boolean(phone || contact.has_phone || person.has_mobile),
      leadocean_id: resolvedLoId,
      ai_ark_id: resolvedLoId ? `lo_${resolvedLoId}` : person.ai_ark_id,
      raw_data: updatedRaw
    });

    const { data: updatedPerson } = await supabase
      .from('people')
      .update(updateFields)
      .eq('id', person.id)
      .select('*, master_companies(name, domain, linkedin_url)')
      .single();

    if (clientId) {
      await supabase.from('client_unlocked_people').upsert(
        {
          client_id: clientId,
          person_id: person.id,
          source: 'leadocean_enrichment',
          cost_credits: hasContactHit ? 1 : 0,
          stage: 'new_lead',
          updated_at: new Date().toISOString()
        },
        { onConflict: 'client_id,person_id', ignoreDuplicates: true }
      );
    }

    await supabase.from('api_credit_ledger').insert({
      client_id: clientId,
      provider: 'leadocean',
      operation: 'contact_unlock',
      credits_used: hasContactHit ? 1 : 0,
      cost_usd: hasContactHit ? 0.05 : 0,
      target_name: resolvedFullName || person.full_name,
      target_email: workEmail,
      target_domain: person.master_companies?.domain || null,
      person_id: person.id,
      company_id: person.company_id,
      status: hasContactHit ? 'success' : 'no_data'
    });

    const hydratedPerson = updatedPerson
      ? hydrateOut(updatedPerson)
      : hydrateOut({ ...person, ...updateFields });

    return { success: true, person: hydratedPerson };
  })();

  inFlightUnlocks.set(personDbId, promise);
  try {
    return await promise;
  } finally {
    inFlightUnlocks.delete(personDbId);
  }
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
    .select('id, company_id, full_name, linkedin_url, phone, raw_data, master_companies(domain)')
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
    return { success: false, error: 'No direct phone number found' };
  }

  await supabase.from('people').update({ phone, has_mobile: true }).eq('id', personDbId);
  if (clientId) {
    await supabase.from('client_unlocked_people').upsert(
      {
        client_id: clientId,
        person_id: personDbId,
        source: 'leadocean_mobile',
        cost_credits: 1,
        stage: 'new_lead',
        updated_at: new Date().toISOString()
      },
      { onConflict: 'client_id,person_id', ignoreDuplicates: true }
    );
  }
  await supabase.from('api_credit_ledger').insert({
    client_id: clientId,
    provider: 'leadocean',
    operation: 'contact_unlock_mobile',
    credits_used: 1,
    cost_usd: 0,
    target_name: person.full_name,
    target_domain: (person as any).master_companies?.domain || null,
    person_id: personDbId,
    company_id: person.company_id,
    status: 'success'
  });

  return { success: true, phone };
}
