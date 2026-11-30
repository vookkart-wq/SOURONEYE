import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { generateEmailPermutations } from '../../shared/emailPermutations.ts';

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
}

function extractCleanName(
  firstName?: string | null,
  lastName?: string | null,
  linkedinUrl?: string | null,
  fullName?: string | null
): { firstName: string; lastName: string } {
  let first = (firstName || '').trim();
  let last = (lastName || '').trim();

  if ((!last || last.includes('*') || first.includes('*')) && linkedinUrl) {
    const match = linkedinUrl.match(/linkedin\.com\/in\/([^/?#]+)/i);
    if (match) {
      const slug = decodeURIComponent(match[1])
        .trim()
        .replace(/-[0-9a-f]{6,}$/i, '')
        .replace(/-[0-9]{4,}$/i, '');
      const parts = slug.split('-').map((p) => p.trim()).filter(Boolean);
      if (parts.length >= 2) {
        if (!first || first.includes('*')) first = parts[0];
        if (!last || last.includes('*')) last = parts.slice(1).join(' ');
      }
    }
  }

  if (!first && fullName) {
    const parts = fullName.replace(/\*/g, '').trim().split(/\s+/);
    first = parts[0] || '';
    if (!last) last = parts.slice(1).join(' ');
  }

  return {
    firstName: first.replace(/\*/g, '').trim(),
    lastName: last.replace(/\*/g, '').trim()
  };
}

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

  if (person.work_email && person.email_status === 'verified') {
    return {
      success: true,
      verifiedEmail: person.work_email,
      emailStatus: 'verified',
      cached: true
    };
  }

  // Dedupe: skip if already attempted and forceRetry not requested
  if (!options.forceRetry && person.raw_data?.permutation_attempted && !person.work_email) {
    return {
      success: false,
      emailStatus: person.email_status || 'not_found',
      isCatchAll: person.email_status === 'catch_all',
      cached: true
    };
  }

  const domain = person.master_companies?.domain || '';
  const { firstName, lastName } = extractCleanName(
    person.first_name,
    person.last_name,
    person.linkedin_url,
    person.full_name
  );

  const emails = generateEmailPermutations(firstName, lastName, domain);
  if (emails.length === 0) {
    return { success: false, emailStatus: 'not_found', error: 'Missing person name or corporate domain' };
  }

  // Create bulk verification task on Reoon
  const createRes = await fetch('https://emailverifier.reoon.com/api/v1/create-bulk-verification-task/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: `SouronEye ${person.full_name}`.slice(0, 40),
      emails,
      key: reoonKey
    })
  });

  if (!createRes.ok) {
    return { success: false, emailStatus: 'error', error: `Reoon HTTP ${createRes.status}` };
  }
  const createData = (await createRes.json()) as any;
  if (createData.status !== 'success' || !createData.task_id) {
    return { success: false, emailStatus: 'error', error: createData.reason || 'Failed to create Reoon task' };
  }

  // Poll for result (up to ~30s)
  let results: Record<string, ReoonEmailResult> = {};
  let completed = false;
  for (let i = 0; i < 20; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const pollRes = await fetch(
      `https://emailverifier.reoon.com/api/v1/get-result-bulk-verification-task/?key=${encodeURIComponent(reoonKey)}&task_id=${encodeURIComponent(String(createData.task_id))}`
    );
    if (!pollRes.ok) continue;
    const pollJson = (await pollRes.json()) as any;
    if (pollJson.status === 'completed') {
      results = pollJson.results || {};
      completed = true;
      break;
    }
  }

  if (!completed) {
    return { success: false, emailStatus: 'error', error: 'Reoon verification timed out' };
  }

  // Pick best safe email (V1 strict safe check: safe/is_safe_to_send, SMTP deliverable, not disposable/spamtrap)
  const ordered = emails.map((e) => results[e]).filter(Boolean);
  const strictSafe = ordered.find(
    (r) =>
      (r.status === 'safe' || r.is_safe_to_send) &&
      r.is_safe_to_send &&
      !r.is_disposable &&
      (!r.is_spamtrap || r.is_spamtrap === 'None') &&
      r.can_connect_smtp !== false &&
      r.mx_accepts_mail !== false
  );
  const catchAllHit = ordered.find((r) => r.is_catch_all || r.status === 'catch_all');
  const winner = strictSafe;
  const emailStatus = strictSafe ? 'verified' : catchAllHit ? 'catch_all' : 'not_found';
  const verifiedEmail = winner?.email || null;

  await supabase
    .from('people')
    .update({
      work_email: verifiedEmail || person.work_email || null,
      email_status: verifiedEmail ? 'verified' : emailStatus,
      raw_data: {
        ...(person.raw_data || {}),
        permutation_attempted: true,
        permutation_checked_at: new Date().toISOString()
      }
    })
    .eq('id', person.id);

  await supabase.from('api_credit_ledger').insert({
    client_id: clientId,
    provider: 'reoon',
    operation: 'permutation_verify',
    credits_used: verifiedEmail ? 1 : 0,
    cost_usd: verifiedEmail ? emails.length * 0.002 : 0,
    target_name: person.full_name,
    target_email: verifiedEmail,
    target_domain: domain,
    person_id: person.id,
    company_id: person.company_id,
    status: verifiedEmail ? 'success' : 'failed'
  });

  if (verifiedEmail && clientId && options.unlockToPipeline) {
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
    isCatchAll: Boolean(catchAllHit)
  };
}
