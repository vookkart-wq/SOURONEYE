import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { cleanCorporateDomain, generateEmailPermutations } from '../../shared/emailPermutations.ts';
import { isCurrentCompanyEmail } from '../../shared/emailDomain.ts';
import type { Person } from '../../shared/types.ts';

export interface ReoonEmailResult {
  email: string;
  status: string;
  is_safe_to_send: boolean;
  is_deliverable: boolean;
  is_catch_all: boolean;
  is_disposable?: boolean;
  is_spamtrap?: boolean | string;
  can_connect_smtp?: boolean;
  mx_accepts_mail?: boolean;
  mx_records?: string[];
}

export interface BulkPermutationPersonResult {
  personId: string;
  verifiedEmail?: string;
  emailStatus: 'verified' | 'not_found' | 'catch_all';
  isSafeToSend?: boolean;
  isCatchAll?: boolean;
}

const REOON_BULK_CHUNK_SIZE = 500;

function extractCleanName(
  firstName?: string | null,
  lastName?: string | null,
  linkedinUrl?: string | null,
  fullName?: string | null
): { firstName: string; lastName: string } {
  let first = (firstName || '').trim();
  let last = (lastName || '').trim();

  if ((!last || !first) && linkedinUrl) {
    const match = linkedinUrl.match(/linkedin\.com\/in\/([^/?#]+)/i);
    if (match) {
      const slug = decodeURIComponent(match[1])
        .trim()
        .replace(/-[0-9a-f]{6,}$/i, '')
        .replace(/-[0-9]{4,}$/i, '');
      const parts = slug
        .split('-')
        .map((p) => p.trim())
        .filter(Boolean);
      if (parts.length >= 2) {
        if (!first) first = parts[0];
        if (!last) last = parts.slice(1).join(' ');
      }
    }
  }

  if (!first && fullName) {
    const parts = fullName.trim().split(/\s+/);
    first = parts[0] || '';
    if (!last) last = parts.slice(1).join(' ');
  }

  return {
    firstName: first.replace(/\*/g, '').trim(),
    lastName: last.replace(/\*/g, '').trim()
  };
}

function pickBestReoonResult(
  ordered: ReoonEmailResult[],
  allowSafeCatchAll: boolean
): {
  winner: ReoonEmailResult | undefined;
  emailStatus: 'verified' | 'catch_all' | 'not_found';
  isCatchAll: boolean;
} {
  const isCleanMailbox = (r: ReoonEmailResult) =>
    !r.is_disposable && (!r.is_spamtrap || r.is_spamtrap === 'None');

  const isCatchAllHit = (r: ReoonEmailResult) =>
    Boolean(r.is_catch_all || r.status === 'catch_all');

  const anyCatchAll = ordered.some(isCatchAllHit);

  // Strict non-catchall check: requires explicit SMTP & MX acceptance and non-catch-all safe/valid
  const strictSafe = ordered.find(
    (r) =>
      (r.status === 'safe' || r.status === 'valid' || r.is_safe_to_send === true) &&
      r.is_safe_to_send === true &&
      !isCatchAllHit(r) &&
      isCleanMailbox(r) &&
      r.can_connect_smtp === true &&
      r.mx_accepts_mail === true
  );

  if (strictSafe) {
    return {
      winner: strictSafe,
      emailStatus: 'verified',
      isCatchAll: anyCatchAll
    };
  }

  if (allowSafeCatchAll) {
    const safeCatchAll = ordered.find(
      (r) =>
        isCatchAllHit(r) &&
        r.is_safe_to_send === true &&
        isCleanMailbox(r) &&
        r.can_connect_smtp === true &&
        r.mx_accepts_mail === true
    );
    if (safeCatchAll) {
      return {
        winner: safeCatchAll,
        emailStatus: 'catch_all',
        isCatchAll: true
      };
    }
  }

  return {
    winner: undefined,
    emailStatus: anyCatchAll ? 'catch_all' : 'not_found',
    isCatchAll: anyCatchAll
  };
}

function buildVerifiedRawData(
  existingRaw: any,
  verifiedEmail: string,
  emailStatus: 'verified' | 'catch_all',
  domain: string,
  result: ReoonEmailResult
): Record<string, any> {
  return {
    ...(existingRaw || {}),
    permutation_attempted: true,
    permutation_checked_at: new Date().toISOString(),
    catch_all_domain: emailStatus === 'catch_all',
    email: {
      state: 'DONE',
      output: [
        {
          address: verifiedEmail,
          found: true,
          status: emailStatus === 'verified' ? 'VALID' : 'CATCH_ALL',
          subStatus: emailStatus === 'catch_all' ? 'CATCH_ALL' : 'EMPTY',
          domainType: 'SMTP',
          date: new Date().toISOString(),
          free: false,
          generic: false,
          source: 'corporate_permutation',
          mx: {
            found: Boolean(result.mx_accepts_mail),
            record: result.mx_records?.[0] || `mail.${domain}`,
            provider: 'smtp_verified'
          }
        }
      ]
    }
  };
}

async function runSingleReoonBulkTask(
  emails: string[],
  reoonKey: string,
  taskName: string
): Promise<{
  ok: boolean;
  results: Record<string, ReoonEmailResult>;
  error?: string;
}> {
  const createRes = await fetch('https://emailverifier.reoon.com/api/v1/create-bulk-verification-task/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: taskName.slice(0, 40),
      emails,
      key: reoonKey
    })
  });

  if (!createRes.ok && createRes.status !== 201) {
    return { ok: false, results: {}, error: `Reoon HTTP ${createRes.status}` };
  }
  const createData = (await createRes.json()) as any;
  if (createData.status !== 'success' || !createData.task_id) {
    return { ok: false, results: {}, error: createData.reason || 'Failed to create Reoon task' };
  }

  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const pollRes = await fetch(
      `https://emailverifier.reoon.com/api/v1/get-result-bulk-verification-task/?key=${encodeURIComponent(
        reoonKey
      )}&task_id=${encodeURIComponent(String(createData.task_id))}`
    );
    if (!pollRes.ok) continue;
    const pollJson = (await pollRes.json()) as any;
    if (pollJson.status === 'completed') {
      return { ok: true, results: pollJson.results || {} };
    }
    if (pollJson.status === 'error') {
      return { ok: false, results: {}, error: pollJson.reason || 'Reoon task error' };
    }
  }

  return { ok: false, results: {}, error: 'Reoon verification timed out' };
}

async function runChunkedReoonBulkTasks(
  emails: string[],
  reoonKey: string,
  taskPrefix: string
): Promise<{ ok: boolean; results: Record<string, ReoonEmailResult>; checkedCount: number; error?: string }> {
  const merged: Record<string, ReoonEmailResult> = {};
  let checkedCount = 0;
  let lastError: string | undefined;

  for (let i = 0; i < emails.length; i += REOON_BULK_CHUNK_SIZE) {
    const chunk = emails.slice(i, i + REOON_BULK_CHUNK_SIZE);
    const chunkIdx = Math.floor(i / REOON_BULK_CHUNK_SIZE) + 1;
    const res = await runSingleReoonBulkTask(chunk, reoonKey, `${taskPrefix} #${chunkIdx}`);
    if (res.ok) {
      Object.assign(merged, res.results);
      checkedCount += chunk.length;
    } else {
      lastError = res.error;
    }
  }

  return {
    ok: checkedCount > 0,
    results: merged,
    checkedCount,
    error: checkedCount > 0 ? undefined : lastError
  };
}

const inFlightPermutations = new Map<
  string,
  Promise<{
    success: boolean;
    verifiedEmail?: string;
    emailStatus: string;
    isCatchAll?: boolean;
    cached?: boolean;
    error?: string;
  }>
>();

export async function verifyPersonEmailOnServer(
  personId: string,
  clientId: string | null,
  options: { allowSafeCatchAll?: boolean; unlockToPipeline?: boolean; forceRetry?: boolean } = {}
): Promise<{
  success: boolean;
  verifiedEmail?: string;
  emailStatus: string;
  isCatchAll?: boolean;
  cached?: boolean;
  error?: string;
}> {
  const existingPromise = inFlightPermutations.get(personId);
  if (existingPromise) {
    return existingPromise;
  }

  const executionPromise = (async () => {
    const reoonKey = getServerEnv().REOON_API_KEY;
    if (!reoonKey) {
      return { success: false, emailStatus: 'error', error: 'REOON_API_KEY not configured' };
    }

    const supabase = getServiceSupabase();
    const { data: person, error } = await supabase
      .from('people')
      .select('*, master_companies(id, name, domain)')
      .eq('id', personId)
      .maybeSingle();

    if (error || !person) {
      return { success: false, emailStatus: 'error', error: 'Person not found' };
    }

    const emailCtx = {
      companyDomain: person.master_companies?.domain || person.raw_data?.company?.link?.domain || '',
      companyName: person.master_companies?.name || person.raw_data?.company?.summary?.name || '',
      rawData: person.raw_data
    };
    const existingIsCurrent = isCurrentCompanyEmail(person.work_email, emailCtx);

    if (
      existingIsCurrent &&
      person.work_email &&
      (person.email_status === 'verified' ||
        (options.allowSafeCatchAll && person.email_status === 'catch_all'))
    ) {
      return {
        success: true,
        verifiedEmail: person.work_email,
        emailStatus: person.email_status,
        isCatchAll: person.email_status === 'catch_all',
        cached: true
      };
    }

    if (!options.forceRetry && person.raw_data?.permutation_attempted && !existingIsCurrent) {
      return {
        success: false,
        emailStatus: person.email_status || 'not_found',
        isCatchAll: person.email_status === 'catch_all',
        cached: true
      };
    }

    const domain = cleanCorporateDomain(
      person.master_companies?.domain || person.raw_data?.company?.link?.domain || '',
      true
    );
    const { firstName, lastName } = extractCleanName(
      person.first_name || person.raw_data?.profile_data?.profile_first_name,
      person.last_name || person.raw_data?.profile_data?.profile_last_name,
      person.linkedin_url || person.raw_data?.profile_data?.profile_url,
      person.full_name
    );

    const emails = generateEmailPermutations(firstName, lastName, domain);
    if (emails.length === 0) {
      return { success: false, emailStatus: 'not_found', error: 'Missing person name or corporate domain' };
    }

    const bulk = await runChunkedReoonBulkTasks(
      emails,
      reoonKey,
      `SouronEye ${person.full_name || firstName}`
    );

    if (!bulk.ok) {
      return { success: false, emailStatus: 'error', error: bulk.error || 'Reoon verification failed' };
    }

    const ordered = emails.map((e) => bulk.results[e]).filter(Boolean);
    const { winner, emailStatus, isCatchAll } = pickBestReoonResult(
      ordered,
      Boolean(options.allowSafeCatchAll)
    );
    const verifiedEmail = winner?.email || null;

    const updatedRaw =
      verifiedEmail && winner
        ? buildVerifiedRawData(
            person.raw_data,
            verifiedEmail,
            emailStatus === 'catch_all' ? 'catch_all' : 'verified',
            domain,
            winner
          )
        : {
            ...(person.raw_data || {}),
            permutation_attempted: true,
            permutation_checked_at: new Date().toISOString(),
            catch_all_domain: isCatchAll
          };

    await supabase
      .from('people')
      .update({
        work_email: verifiedEmail || (existingIsCurrent ? person.work_email : null),
        email_status: verifiedEmail ? emailStatus : existingIsCurrent ? person.email_status : emailStatus,
        raw_data: updatedRaw
      })
      .eq('id', person.id);

    await supabase.from('api_credit_ledger').insert({
      client_id: clientId,
      provider: 'reoon',
      operation: 'permutation_verify',
      credits_used: bulk.checkedCount,
      cost_usd: Number((bulk.checkedCount * 0.002).toFixed(4)),
      target_name: person.full_name,
      target_email: verifiedEmail,
      target_domain: domain,
      person_id: person.id,
      company_id: person.company_id,
      status: verifiedEmail ? 'success' : 'not_found'
    });

    if (verifiedEmail && clientId) {
      await supabase.from('client_unlocked_people').upsert(
        {
          client_id: clientId,
          person_id: person.id,
          source: 'reoon_permutation',
          cost_credits: 1,
          stage: 'new_lead',
          updated_at: new Date().toISOString()
        },
        { onConflict: 'client_id,person_id', ignoreDuplicates: true }
      );
    }

    return {
      success: Boolean(verifiedEmail),
      verifiedEmail: verifiedEmail || undefined,
      emailStatus,
      isCatchAll
    };
  })();

  inFlightPermutations.set(personId, executionPromise);
  try {
    return await executionPromise;
  } finally {
    inFlightPermutations.delete(personId);
  }
}

/**
 * Stage 3.5 parallel Reoon bulk permutation verification for exports.
 * Generates 15 permutations per missing-email contact, chunks them into Reoon bulk tasks,
 * evaluates results, persists DB & raw_data.email, upserts client_unlocked_people, and logs task burn.
 */
export async function verifyPeoplePermutationsBulk(
  items: Array<
    Pick<
      Person,
      | 'id'
      | 'company_id'
      | 'company_domain'
      | 'full_name'
      | 'first_name'
      | 'last_name'
      | 'linkedin_url'
      | 'work_email'
      | 'email_status'
      | 'raw_data'
    > & { company_name?: string | null }
  >,
  clientId: string | null,
  options: { allowSafeCatchAll?: boolean } = {}
): Promise<Map<string, BulkPermutationPersonResult>> {
  const resultsMap = new Map<string, BulkPermutationPersonResult>();
  if (!Array.isArray(items) || items.length === 0) return resultsMap;

  const reoonKey = getServerEnv().REOON_API_KEY;
  if (!reoonKey) return resultsMap;

  const supabase = getServiceSupabase();

  const missingCompanyIds = Array.from(
    new Set(
      items
        .filter((p) => p?.id && (!p.company_domain || !p.company_name) && p.company_id)
        .map((p) => p.company_id)
    )
  );
  const companyDomainMap = new Map<string, string>();
  const companyNameMap = new Map<string, string>();
  if (missingCompanyIds.length > 0) {
    for (let i = 0; i < missingCompanyIds.length; i += 200) {
      const slice = missingCompanyIds.slice(i, i + 200);
      const { data: comps } = await supabase
        .from('master_companies')
        .select('id, name, domain')
        .in('id', slice);
      for (const c of comps || []) {
        if (c.domain) {
          const clean = cleanCorporateDomain(c.domain, true);
          if (clean) companyDomainMap.set(c.id, clean);
        }
        if (c.name) companyNameMap.set(c.id, c.name);
      }
    }
  }

  const getEmailCtx = (p: (typeof items)[number]) => ({
    companyDomain:
      p.company_domain ||
      (p.company_id ? companyDomainMap.get(p.company_id) || '' : '') ||
      p.raw_data?.company?.link?.domain ||
      '',
    companyName:
      p.company_name ||
      (p.company_id ? companyNameMap.get(p.company_id) || '' : '') ||
      p.raw_data?.company?.summary?.name ||
      '',
    rawData: p.raw_data
  });

  const candidates = items.filter((p) => {
    if (!p?.id) return false;
    if (!p.work_email || p.work_email.trim().length === 0) return true;
    return !isCurrentCompanyEmail(p.work_email, getEmailCtx(p));
  });
  if (candidates.length === 0) return resultsMap;

  const candidateInfoList: Array<{
    person: (typeof candidates)[number];
    domain: string;
    permutations: string[];
  }> = [];
  const allPermutations: string[] = [];

  for (const person of candidates) {
    const existingIsCurrent = isCurrentCompanyEmail(person.work_email, getEmailCtx(person));
    if (person.raw_data?.permutation_attempted && !existingIsCurrent) {
      resultsMap.set(person.id, {
        personId: person.id,
        emailStatus: person.email_status === 'catch_all' ? 'catch_all' : 'not_found',
        isCatchAll: person.email_status === 'catch_all'
      });
      continue;
    }

    const { firstName, lastName } = extractCleanName(
      person.first_name || person.raw_data?.profile_data?.profile_first_name || person.raw_data?.profile?.first_name,
      person.last_name || person.raw_data?.profile_data?.profile_last_name || person.raw_data?.profile?.last_name,
      person.linkedin_url || person.raw_data?.profile_data?.profile_url || person.raw_data?.link?.linkedin,
      person.full_name
    );

    const domain = cleanCorporateDomain(
      person.company_domain ||
        (person.company_id ? companyDomainMap.get(person.company_id) || '' : '') ||
        person.raw_data?.company?.link?.domain ||
        '',
      true
    );

    const perms = generateEmailPermutations(firstName, lastName, domain);
    if (!domain || perms.length === 0) {
      resultsMap.set(person.id, { personId: person.id, emailStatus: 'not_found' });
      continue;
    }

    candidateInfoList.push({ person, domain, permutations: perms });
    allPermutations.push(...perms);
  }

  if (candidateInfoList.length === 0 || allPermutations.length === 0) {
    return resultsMap;
  }

  const deduplicatedPermutations = Array.from(new Set(allPermutations));
  const bulk = await runChunkedReoonBulkTasks(
    deduplicatedPermutations,
    reoonKey,
    `SouronEye Batch ${candidateInfoList.length}`
  );

  if (!bulk.ok) {
    return resultsMap;
  }

  const totalChecked = bulk.checkedCount;
  const baseCredits = Math.floor(totalChecked / candidateInfoList.length);
  const remainder = totalChecked % candidateInfoList.length;

  for (let idx = 0; idx < candidateInfoList.length; idx++) {
    const { person, domain, permutations } = candidateInfoList[idx];
    const ordered = permutations.map((e) => bulk.results[e]).filter(Boolean);
    const { winner, emailStatus, isCatchAll } = pickBestReoonResult(
      ordered,
      Boolean(options.allowSafeCatchAll)
    );
    const verifiedEmail = winner?.email || null;

    const updatedRaw =
      verifiedEmail && winner
        ? buildVerifiedRawData(
            person.raw_data,
            verifiedEmail,
            emailStatus === 'catch_all' ? 'catch_all' : 'verified',
            domain,
            winner
          )
        : {
            ...(person.raw_data || {}),
            permutation_attempted: true,
            permutation_checked_at: new Date().toISOString(),
            catch_all_domain: isCatchAll
          };

    await supabase
      .from('people')
      .update({
        work_email: verifiedEmail || null,
        email_status: emailStatus,
        raw_data: updatedRaw
      })
      .eq('id', person.id);

    if (verifiedEmail && clientId) {
      await supabase.from('client_unlocked_people').upsert(
        {
          client_id: clientId,
          person_id: person.id,
          source: 'reoon_permutation',
          cost_credits: 1,
          stage: 'new_lead',
          updated_at: new Date().toISOString()
        },
        { onConflict: 'client_id,person_id', ignoreDuplicates: true }
      );
    }

    const creditShare = baseCredits + (idx < remainder ? 1 : 0);
    await supabase.from('api_credit_ledger').insert({
      client_id: clientId,
      provider: 'reoon',
      operation: 'permutation_verify',
      credits_used: creditShare,
      cost_usd: Number((creditShare * 0.002).toFixed(4)),
      target_name: person.full_name,
      target_email: verifiedEmail,
      target_domain: domain,
      person_id: person.id,
      company_id: person.company_id,
      status: verifiedEmail ? 'success' : 'not_found'
    });

    resultsMap.set(person.id, {
      personId: person.id,
      verifiedEmail: verifiedEmail || undefined,
      emailStatus,
      isSafeToSend: Boolean(verifiedEmail),
      isCatchAll
    });
  }

  return resultsMap;
}
