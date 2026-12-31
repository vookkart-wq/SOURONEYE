import https from 'https';
import Papa from 'papaparse';
import { getServiceSupabase } from '../db.ts';
import { getServerEnv } from '../env.ts';
import { cleanJobDescriptionForAi } from '../../shared/jobHtmlParser.ts';
import { isCurrentCompanyEmail } from '../../shared/emailDomain.ts';
import {
  getMaxBackupsForCompanySize,
  rankHiringTeamDeterministic,
  sanitizeRosterForSourcingPrompt
} from '../../shared/hiringTeamHeuristics.ts';
import type { AiTargetContact, AiTargetContactsResult, MasterJob, Person } from '../../shared/types.ts';
import { enrichSinglePersonLeadOcean, scanCompanyRosterServer } from './leadOcean.ts';
import { verifyPeoplePermutationsBulk } from './emailVerifier.ts';
import { formatCleanExportDate } from './exportFormatter.ts';

const inFlightExports = new Set<string>();

const SOURCING_SYSTEM_PROMPT = `You are an elite executive headhunter and recruitment search firm strategist.
Your sole mission is to help a recruitment agency owner win client business by identifying the ECONOMIC BUYER (Hiring Authority) at a target company who has the executive authority and budget to sanction an external recruitment agency to fulfill an open vacancy.

CORE AGENCY RECRUITMENT LOGIC & ROLE AWARENESS:
- NEVER RECOMMEND PEERS: DO NOT choose employees holding the same or peer job title as the vacancy.
- NEVER RECOMMEND UNRELATED DOMAINS: Do not choose sales reps or marketing managers for engineering roles, or engineers for marketing roles.
- TARGET THE MANAGER 1-TO-2 TIERS ABOVE:
  1. PRIMARY (Direct Hiring Authority): The department director/VP/manager who directly oversees this role.
  2. BACKUP #1 (Operational / Executive Signer): The C-suite or senior executive who signs off on department budget (COO, VP Operations, CTO, or Founder/CEO).
  3. BACKUP #2 (Talent Acquisition Leader): Head of Talent Acquisition, Director of Recruiting, or VP People (only if relevant for larger companies).

HARD EXCLUSIONS — NEVER RECOMMEND:
- Anyone holding the same or similar individual contributor title as the vacancy being recruited for.
- Executive Assistants, Chiefs of Staff, or Administrative roles.
- Junior employees, interns, or unrelated departmental staff.

OUTPUT FORMAT: Strict valid JSON matching this exact structure:
{
  "primary": {
    "person_id": "exact_id_from_roster",
    "title": "exact title",
    "location": "location",
    "reason": "concise 1-2 sentence rationale explaining their authority to sanction an external agency and fulfill this vacancy",
    "confidence": "high|medium|low"
  },
  "backups": [
    {
      "person_id": "exact_id_from_roster",
      "title": "exact title",
      "location": "location",
      "reason": "concise 1-2 sentence rationale explaining why this is a valid alternate hiring authority or budget signer",
      "confidence": "high|medium|low"
    }
  ]
}`;

async function runWithConcurrency<T, R>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  if (items.length === 0) return [];
  const results: R[] = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (nextIdx < items.length) {
      const idx = nextIdx++;
      results[idx] = await fn(items[idx], idx);
    }
  }

  const workerCount = Math.min(concurrency, items.length);
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

export function sanitizeCsvCell(val: unknown): string {
  const s = val === null || val === undefined ? '' : String(val);
  if (/^[=+\-@\t\r]/.test(s)) return `'${s}`;
  return s;
}

interface ServerCascadeTier {
  portal: 'openai' | 'deepseek' | 'openrouter' | 'bitdeer' | 'deepinfra';
  enabled: boolean;
  model: string;
}

async function getServerAiCascadeTiers(): Promise<ServerCascadeTier[]> {
  const env = getServerEnv();
  const keyMap: Record<ServerCascadeTier['portal'], string | undefined> = {
    openai: env.OPENAI_API_KEY,
    deepseek: env.DEEPSEEK_API_KEY,
    openrouter: env.OPENROUTER_API_KEY,
    bitdeer: env.BITDEER_API_KEY,
    deepinfra: env.DEEPINFRA_API_KEY
  };

  const defaults: ServerCascadeTier[] = [
    { portal: 'deepinfra', enabled: Boolean(env.DEEPINFRA_API_KEY), model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214' },
    { portal: 'openai', enabled: Boolean(env.OPENAI_API_KEY), model: 'gpt-6-luna' },
    { portal: 'deepseek', enabled: Boolean(env.DEEPSEEK_API_KEY), model: 'deepseek-chat' },
    { portal: 'openrouter', enabled: Boolean(env.OPENROUTER_API_KEY), model: 'openai/gpt-6-luna' }
  ];

  try {
    const supabase = getServiceSupabase();
    const { data } = await supabase
      .from('system_settings')
      .select('value')
      .eq('key', 'ai_priority_cascade')
      .maybeSingle();
    const tiers = data?.value?.tiers;
    if (Array.isArray(tiers) && tiers.length > 0) {
      const enabledConfigured = tiers
        .filter((t: any) => t && t.enabled && keyMap[t.portal as ServerCascadeTier['portal']])
        .sort((a: any, b: any) => (a.priority ?? a.tier ?? 99) - (b.priority ?? b.tier ?? 99))
        .map((t: any) => ({
          portal: t.portal as ServerCascadeTier['portal'],
          enabled: true,
          model: String(t.model || 'gpt-6-luna')
        }));
      if (enabledConfigured.length > 0) return enabledConfigured;
    }
  } catch {
    // Fallback to defaults
  }
  return defaults.filter((t) => t.enabled && keyMap[t.portal]);
}

async function callServerSourcingCascade(
  job: MasterJob,
  roster: Person[],
  maxBackups: number,
  customPrompt?: string | null
): Promise<{ parsed: { primary?: any; backups?: any[] }; model: string } | null> {
  const env = getServerEnv();
  const tiers = await getServerAiCascadeTiers();
  if (tiers.length === 0) return null;

  const sanitized = sanitizeRosterForSourcingPrompt(roster);
  const candidates = (sanitized.length > 0 ? sanitized : roster).slice(0, 400);
  if (candidates.length === 0) return null;

  const rosterLines = candidates
    .map((c) => `[id: ${c.id}] Title: ${c.title || 'Team Member'}${c.location ? ` | ${c.location}` : ''}`)
    .join('\n');

  const maxMembers = 1 + maxBackups;
  const sizeRule =
    maxBackups === 0
      ? '(Company size is under 20: select ONLY 1 primary hiring authority, leave backups as an empty array [])'
      : `(Select 1 Primary and up to ${maxBackups} ranked backups based on company size; total up to ${maxMembers} decision-makers)`;

  const basePrompt = customPrompt?.trim() || SOURCING_SYSTEM_PROMPT;
  const systemContent = basePrompt.includes('{{MAX_BACKUPS}}')
    ? basePrompt.replace(/\{\{MAX_BACKUPS\}\}/g, String(maxBackups))
    : `${basePrompt}\n\n${sizeRule}`;

  const cleanedJd = cleanJobDescriptionForAi(job.description || '').slice(0, 3500);
  const userContent = `JOB TITLE: ${job.title}
COMPANY: ${job.company_name || 'Target Company'}
JOB LOCATION: ${job.location || 'Not specified'}
DEPARTMENT: ${job.department || 'Not specified'}
SENIORITY: ${job.seniority_level || 'Not specified'}
WORKPLACE: ${job.workplace_type || 'Not specified'}

JOB DESCRIPTION:
"""
${cleanedJd}
"""

ANONYMOUS COMPANY ROSTER:
"""
${rosterLines}
"""`;

  const endpointMap: Record<ServerCascadeTier['portal'], { host: string; path: string; key?: string }> = {
    openai: { host: 'api.openai.com', path: '/v1/chat/completions', key: env.OPENAI_API_KEY },
    deepseek: { host: 'api.deepseek.com', path: '/v1/chat/completions', key: env.DEEPSEEK_API_KEY },
    openrouter: { host: 'openrouter.ai', path: '/api/v1/chat/completions', key: env.OPENROUTER_API_KEY },
    bitdeer: { host: 'api-inference.bitdeer.ai', path: '/v1/chat/completions', key: env.BITDEER_API_KEY },
    deepinfra: { host: 'api.deepinfra.com', path: '/v1/openai/chat/completions', key: env.DEEPINFRA_API_KEY }
  };

  for (const tier of tiers) {
    const ep = endpointMap[tier.portal];
    if (!ep?.key) continue;

    const bodyObj: Record<string, any> = {
      model: tier.model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemContent },
        { role: 'user', content: userContent }
      ]
    };
    const payload = JSON.stringify(bodyObj);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${ep.key}`,
      'Content-Length': String(Buffer.byteLength(payload))
    };
    if (tier.portal === 'openrouter') {
      headers['HTTP-Referer'] = env.PUBLIC_APP_URL || 'https://souroneye.io';
      headers['X-Title'] = 'Souron Eye';
    } else if (tier.portal === 'bitdeer') {
      headers['x-api-key'] = ep.key;
    }

    const parsed = await new Promise<{ primary?: any; backups?: any[] } | null>((resolve) => {
      const req = https.request(
        { hostname: ep.host, port: 443, path: ep.path, method: 'POST', timeout: 25_000, headers },
        (res) => {
          let data = '';
          res.on('data', (chunk) => (data += chunk));
          res.on('end', () => {
            if ((res.statusCode || 500) >= 400) {
              resolve(null);
              return;
            }
            try {
              const outer = JSON.parse(data);
              const content = outer?.choices?.[0]?.message?.content || '';
              const cleaned = content.replace(/```json/gi, '').replace(/```/g, '').trim();
              resolve(JSON.parse(cleaned));
            } catch {
              resolve(null);
            }
          });
        }
      );
      req.on('error', () => resolve(null));
      req.on('timeout', () => {
        req.destroy();
        resolve(null);
      });
      req.write(payload);
      req.end();
    });

    if (parsed?.primary?.person_id) {
      return { parsed, model: tier.model };
    }
  }

  return null;
}

async function resolveTargetContactsForJobServer(
  job: MasterJob,
  companyPeople: Person[],
  companyHeadcount?: number | null,
  companyEmployeeRange?: string | null,
  customPrompt?: string | null
): Promise<AiTargetContactsResult> {
  const byId = new Map(companyPeople.map((p) => [p.id, p]));

  // 1. Check cached ai_target_contacts on master_jobs
  const cached = (job.ai_target_contacts || job.jev_raw?.ai_target_contacts) as
    | AiTargetContactsResult
    | undefined;
  if (cached?.primary && byId.has(cached.primary.person_id)) {
    return cached;
  }

  const maxBackups = getMaxBackupsForCompanySize(companyHeadcount, companyEmployeeRange);
  const maxMembers = 1 + maxBackups;

  if (companyPeople.length === 0) {
    return {
      primary: null,
      backups: [],
      jd_signals_used: [],
      analyzed_at: new Date().toISOString(),
      model_used: 'none',
      used_ai: false
    };
  }

  // 2. Try AI Priority Cascade (defaults to gpt-6-luna Tier 1, failing over cleanly)
  try {
    const aiRes = await callServerSourcingCascade(job, companyPeople, maxBackups, customPrompt);
    const aiParsed = aiRes?.parsed;
    if (aiParsed) {
      const picked: AiTargetContact[] = [];
      if (aiParsed.primary?.person_id && byId.has(aiParsed.primary.person_id)) {
        const p = byId.get(aiParsed.primary.person_id)!;
        picked.push({
          person_id: p.id,
          ai_ark_id: p.ai_ark_id,
          name: p.full_name,
          title: p.title,
          location: p.location,
          role_tier: 'primary',
          rank: 1,
          reason: aiParsed.primary.reason || 'Selected by AI Hiring Authority Strategist',
          confidence:
            aiParsed.primary.confidence === 'high' || aiParsed.primary.confidence === 'low'
              ? aiParsed.primary.confidence
              : 'medium',
          work_email: p.work_email || null,
          email_status: p.email_status || null,
          phone: p.phone || null,
          linkedin_url: p.linkedin_url || null,
          person: p
        });
      }

      if (Array.isArray(aiParsed.backups)) {
        for (const b of aiParsed.backups) {
          if (picked.length >= maxMembers) break;
          if (!b?.person_id || !byId.has(b.person_id)) continue;
          if (picked.some((x) => x.person_id === b.person_id)) continue;
          const p = byId.get(b.person_id)!;
          picked.push({
            person_id: p.id,
            ai_ark_id: p.ai_ark_id,
            name: p.full_name,
            title: p.title,
            location: p.location,
            role_tier: picked.length === 0 ? 'primary' : 'backup',
            rank: picked.length + 1,
            reason: b.reason || 'Alternate hiring authority / budget signer',
            confidence: b.confidence === 'high' || b.confidence === 'low' ? b.confidence : 'medium',
            work_email: p.work_email || null,
            email_status: p.email_status || null,
            phone: p.phone || null,
            linkedin_url: p.linkedin_url || null,
            person: p
          });
        }
      }

      if (picked.length > 0) {
        const result: AiTargetContactsResult = {
          primary: picked[0],
          backups: picked.slice(1),
          jd_signals_used: [],
          analyzed_at: new Date().toISOString(),
          model_used: aiRes?.model || 'gpt-6-luna',
          used_ai: true
        };

        const supabase = getServiceSupabase();
        const dbPayload: AiTargetContactsResult = {
          ...result,
          primary: result.primary ? { ...result.primary, person: undefined } : null,
          backups: result.backups.map((b) => ({ ...b, person: undefined }))
        };
        await supabase.from('master_jobs').update({ ai_target_contacts: dbPayload }).eq('id', job.id);
        return result;
      }
    }
  } catch {
    // Fall back to deterministic heuristics
  }

  // 3. Deterministic hiring team heuristics fallback
  const ranked = rankHiringTeamDeterministic(job, companyPeople, maxMembers);
  const mapped: AiTargetContact[] = ranked.map((m, idx) => ({
    person_id: m.person.id,
    ai_ark_id: m.person.ai_ark_id,
    name: m.person.full_name,
    title: m.person.title,
    location: m.person.location,
    role_tier: idx === 0 ? 'primary' : 'backup',
    rank: idx + 1,
    reason: m.whyThisPerson || `Senior stakeholder (${m.person.title || 'Leadership'})`,
    confidence: m.confidence === 'High' ? 'high' : m.confidence === 'Low' ? 'low' : 'medium',
    work_email: m.person.work_email || null,
    email_status: m.person.email_status || null,
    phone: m.person.phone || null,
    linkedin_url: m.person.linkedin_url || null,
    person: m.person
  }));

  return {
    primary: mapped[0] || null,
    backups: mapped.slice(1),
    jd_signals_used: [],
    analyzed_at: new Date().toISOString(),
    model_used: 'deterministic-heuristics',
    used_ai: false
  };
}

interface EvaluatedJobItem {
  masterJob: MasterJob;
  companyObj: any;
  companyPeople: Person[];
  targetResult: AiTargetContactsResult;
}

/**
 * 5-Stage Contact-Enriched CSV Export Pipeline:
 * Stage 1: Resolve target contacts (auto-fetching LeadOcean roster if 0 contacts, AI gpt-6-luna + heuristics fallback)
 * Stage 2: Deduplicate selected people across jobs & check DB cache
 * Stage 3: Enrich contacts missing verified emails via LeadOcean (concurrency 5)
 * Stage 3.5: Parallel Reoon bulk permutation verification (verifyPeoplePermutationsBulk)
 * Stage 4: Write 29-column enriched CSV & persist completed client_exports row
 */
export async function generateJobsExportCsv(
  exportId: string,
  jobIdsArg?: string[],
  clientIdArg?: string | null
): Promise<void> {
  if (inFlightExports.has(exportId)) return;
  inFlightExports.add(exportId);

  const supabase = getServiceSupabase();

  try {
    const { data: exportRow, error: exportLoadErr } = await supabase
      .from('client_exports')
      .select('id, client_id, name, status, metadata, csv_content')
      .eq('id', exportId)
      .maybeSingle();

    if (exportLoadErr || !exportRow) {
      return;
    }
    if (exportRow.status === 'completed' && exportRow.csv_content) {
      return;
    }

    const clientId = clientIdArg !== undefined ? clientIdArg : (exportRow.client_id ?? null);
    let clientCustomPrompt: string | null = null;
    if (clientId) {
      const { data: clRow } = await supabase
        .from('clients')
        .select('ai_settings')
        .eq('id', clientId)
        .maybeSingle();
      if (clRow?.ai_settings?.sourcing_prompt && typeof clRow.ai_settings.sourcing_prompt === 'string') {
        clientCustomPrompt = clRow.ai_settings.sourcing_prompt;
      }
    }
    const jobIds: string[] =
      Array.isArray(jobIdsArg) && jobIdsArg.length > 0
        ? jobIdsArg
        : Array.isArray(exportRow.metadata?.jobIds)
        ? exportRow.metadata.jobIds.map(String)
        : Array.isArray(exportRow.metadata?.job_ids)
        ? exportRow.metadata.job_ids.map(String)
        : [];

    if (jobIds.length === 0) {
      await supabase
        .from('client_exports')
        .update({
          status: 'failed',
          error_message: 'No job IDs found for export'
        })
        .eq('id', exportId);
      return;
    }

    // Step 0: Batch fetch master_jobs + master_companies
    const fetchedJobs: any[] = [];
    for (let i = 0; i < jobIds.length; i += 200) {
      const slice = jobIds.slice(i, i + 200);
      const { data } = await supabase
        .from('master_jobs')
        .select(
          '*, master_companies(id, name, domain, linkedin_url, employee_range, linkedin_headcount, industry, headquarters)'
        )
        .in('id', slice);
      if (data) fetchedJobs.push(...data);
    }

    const jobById = new Map(fetchedJobs.map((j) => [j.id, j]));
    const allJobs = jobIds.map((id) => jobById.get(id)).filter(Boolean);

    if (allJobs.length === 0) {
      throw new Error('No job records found for export');
    }

    // Batch fetch people rosters for all distinct companies
    const companyIds = Array.from(new Set(allJobs.map((j) => j.company_id).filter(Boolean)));
    const peopleByCompany = new Map<string, Person[]>();

    for (let i = 0; i < companyIds.length; i += 100) {
      const slice = companyIds.slice(i, i + 100);
      let offset = 0;
      const PAGE = 1000;
      while (true) {
        const { data: peopleRows } = await supabase
          .from('people')
          .select('*')
          .in('company_id', slice)
          .order('id', { ascending: true })
          .range(offset, offset + PAGE - 1);
        if (!peopleRows || peopleRows.length === 0) break;
        for (const p of peopleRows) {
          const list = peopleByCompany.get(p.company_id) || [];
          list.push(p as Person);
          peopleByCompany.set(p.company_id, list);
        }
        if (peopleRows.length < PAGE) break;
        offset += PAGE;
      }
    }

    // Auto-fetch LeadOcean roster first for companies with 0 contacts (deduplicated per company)
    const emptyCompanyIds = companyIds.filter((cid) => (peopleByCompany.get(cid) || []).length === 0);
    if (emptyCompanyIds.length > 0) {
      await runWithConcurrency(emptyCompanyIds, 5, async (cid) => {
        try {
          const scanRes = await scanCompanyRosterServer(cid, { clientId });
          if (scanRes.success && (scanRes.contactsSaved > 0 || scanRes.totalFound > 0)) {
            const { data: refreshed } = await supabase.from('people').select('*').eq('company_id', cid);
            peopleByCompany.set(cid, (refreshed || []) as Person[]);
          }
        } catch (err: any) {
          console.warn(`[ExportService] Auto-roster fetch warning for ${cid}:`, err?.message);
        }
      });
    }

    // ── STAGE 1: Resolve Target Contacts (concurrency 5) ──
    const evaluatedJobs: EvaluatedJobItem[] = await runWithConcurrency(allJobs, 5, async (rawJob) => {
      const companyObj = Array.isArray(rawJob.master_companies)
        ? rawJob.master_companies[0]
        : rawJob.master_companies;

      const masterJob: MasterJob = {
        ...rawJob,
        company_name: companyObj?.name || rawJob.company_name || 'Target Account',
        company_domain: companyObj?.domain || '',
        company_employee_range: companyObj?.employee_range || undefined,
        company_linkedin_headcount: companyObj?.linkedin_headcount ?? undefined
      };

      const companyPeople = (peopleByCompany.get(rawJob.company_id) || []).map((p) => ({
        ...p,
        company_name: companyObj?.name || p.company_name,
        company_domain: companyObj?.domain || p.company_domain
      }));

      const targetResult = await resolveTargetContactsForJobServer(
        masterJob,
        companyPeople,
        companyObj?.linkedin_headcount,
        companyObj?.employee_range,
        clientCustomPrompt
      );

      return {
        masterJob,
        companyObj,
        companyPeople,
        targetResult
      };
    });

    // ── STAGE 2: Deduplicate People Across Exported Jobs & Check DB Cache ──
    const uniquePeopleMap = new Map<string, Person>();
    for (const ej of evaluatedJobs) {
      const contacts = [ej.targetResult.primary, ...(ej.targetResult.backups || [])].filter(
        Boolean
      ) as AiTargetContact[];

      for (const tc of contacts) {
        const matched =
          ej.companyPeople.find(
            (p) => p.id === tc.person_id || (tc.ai_ark_id && p.ai_ark_id === tc.ai_ark_id)
          ) || tc.person;

        if (matched && matched.id) {
          if (!uniquePeopleMap.has(matched.id)) {
            uniquePeopleMap.set(matched.id, matched);
          }
          if (matched.ai_ark_id && !uniquePeopleMap.has(matched.ai_ark_id)) {
            uniquePeopleMap.set(matched.ai_ark_id, matched);
          }
        }
      }
    }

    const uniqueById = new Map<string, Person>();
    for (const p of uniquePeopleMap.values()) {
      if (p?.id && !uniqueById.has(p.id)) uniqueById.set(p.id, p);
    }

    const candidateIds = Array.from(uniqueById.keys());
    const freshDbMap = new Map<string, any>();
    for (let i = 0; i < candidateIds.length; i += 200) {
      const slice = candidateIds.slice(i, i + 200);
      const { data: dbPeople } = await supabase
        .from('people')
        .select(
          'id, company_id, full_name, first_name, last_name, title, work_email, email_status, linkedin_url, phone, ai_ark_id, raw_data'
        )
        .in('id', slice);
      for (const p of dbPeople || []) freshDbMap.set(p.id, p);
    }

    const toEnrich: Person[] = [];
    for (const person of uniqueById.values()) {
      const dbRow = freshDbMap.get(person.id);
      const merged: Person = dbRow
        ? {
            ...person,
            ...dbRow,
            company_name: person.company_name,
            company_domain: person.company_domain
          }
        : person;

      uniquePeopleMap.set(merged.id, merged);
      if (merged.ai_ark_id) uniquePeopleMap.set(merged.ai_ark_id, merged);

      const hasVerified =
        Boolean(merged.work_email) &&
        merged.email_status === 'verified' &&
        isCurrentCompanyEmail(merged.work_email, {
          companyDomain: merged.company_domain,
          companyName: merged.company_name,
          rawData: merged.raw_data
        });

      if (!hasVerified) {
        toEnrich.push(merged);
      }
    }

    // ── STAGE 3: Enrich Missing Contacts via LeadOcean (concurrency 5) ──
    await runWithConcurrency(toEnrich, 5, async (person) => {
      try {
        const res = await enrichSinglePersonLeadOcean(person.id, clientId, { forceRefresh: false });
        if (res.success && res.person) {
          const enriched: Person = {
            ...person,
            ...res.person,
            company_domain: res.person.company_domain || person.company_domain,
            company_name: res.person.company_name || person.company_name
          };
          uniquePeopleMap.set(person.id, enriched);
          if (enriched.ai_ark_id) uniquePeopleMap.set(enriched.ai_ark_id, enriched);
        }
      } catch (err: any) {
        console.warn(`[ExportService] LeadOcean enrich warning for ${person.id}:`, err?.message);
      }
    });

    // ── STAGE 3.5: Parallel Reoon Bulk Permutation Verification ──
    const missingEmailMap = new Map<string, Person>();
    for (const p of uniquePeopleMap.values()) {
      const hasCurrentEmail =
        Boolean(p?.work_email) &&
        isCurrentCompanyEmail(p.work_email, {
          companyDomain: p.company_domain,
          companyName: p.company_name,
          rawData: p.raw_data
        });
      if (p?.id && !hasCurrentEmail && !missingEmailMap.has(p.id)) {
        missingEmailMap.set(p.id, p);
      }
    }

    if (missingEmailMap.size > 0) {
      try {
        const bulkResults = await verifyPeoplePermutationsBulk(
          Array.from(missingEmailMap.values()),
          clientId
        );
        for (const [pId, permRes] of bulkResults.entries()) {
          const current = uniquePeopleMap.get(pId);
          if (current) {
            const currentMatches = isCurrentCompanyEmail(current.work_email, {
              companyDomain: current.company_domain,
              companyName: current.company_name,
              rawData: current.raw_data
            });
            const patched: Person = {
              ...current,
              work_email: permRes.verifiedEmail || (currentMatches ? current.work_email : undefined),
              email_status: permRes.emailStatus || current.email_status
            };
            uniquePeopleMap.set(pId, patched);
            if (patched.ai_ark_id) uniquePeopleMap.set(patched.ai_ark_id, patched);
          }
        }
      } catch (err: any) {
        console.warn('[ExportService] Reoon bulk verification warning:', err?.message);
      }
    }

    const currentEmailForExport = (p?: Person): string => {
      if (!p?.work_email) return '';
      return isCurrentCompanyEmail(p.work_email, {
        companyDomain: p.company_domain,
        companyName: p.company_name,
        rawData: p.raw_data
      })
        ? p.work_email
        : '';
    };

    // Count unique enriched contacts with current-domain email or phone
    const enrichedIds = new Set<string>();
    for (const p of uniquePeopleMap.values()) {
      if (p?.id && (currentEmailForExport(p) || p.phone)) {
        enrichedIds.add(p.id);
      }
    }

    // ── STAGE 4: Write 37-Column Enriched CSV (symmetric 7 cols per contact, JD last) ──
    const resolvePerson = (tc?: AiTargetContact | null): Person | undefined => {
      if (!tc) return undefined;
      if (tc.person_id && uniquePeopleMap.has(tc.person_id)) return uniquePeopleMap.get(tc.person_id);
      if (tc.ai_ark_id && uniquePeopleMap.has(tc.ai_ark_id)) return uniquePeopleMap.get(tc.ai_ark_id);
      return tc.person;
    };

    const csvRows = evaluatedJobs.map((ej) => {
      const { masterJob, companyObj, targetResult } = ej;
      const primary = resolvePerson(targetResult.primary);
      const b1 = resolvePerson(targetResult.backups?.[0]);
      const b2 = resolvePerson(targetResult.backups?.[1]);
      const b3 = resolvePerson(targetResult.backups?.[2]);

      const primaryEmail = currentEmailForExport(primary);
      const b1Email = currentEmailForExport(b1);
      const b2Email = currentEmailForExport(b2);
      const b3Email = currentEmailForExport(b3);
      const rawRow: Record<string, string> = {
        'Company': masterJob.company_name || '',
        'Role': masterJob.title || '',
        'Domain': masterJob.company_domain || '',
        'Co. LinkedIn': companyObj?.linkedin_url || '',
        'Job Link': masterJob.job_url || '',
        'Location': masterJob.location || 'Not specified',
        'Workplace': masterJob.workplace_type || '',
        'Posted': formatCleanExportDate(masterJob.posted_date),

        'Primary Name': primary?.full_name || targetResult.primary?.name || '',
        'Primary Title': primary?.title || targetResult.primary?.title || '',
        'Primary Email': primaryEmail,
        'Primary Status': primaryEmail ? primary?.email_status || 'verified' : '',
        'Primary Phone': primary?.phone || '',
        'Primary LinkedIn': primary?.linkedin_url || '',
        'Primary Why': targetResult.primary?.reason || '',

        'B1 Name': b1?.full_name || targetResult.backups?.[0]?.name || '',
        'B1 Title': b1?.title || targetResult.backups?.[0]?.title || '',
        'B1 Email': b1Email,
        'B1 Status': b1Email ? b1?.email_status || 'verified' : '',
        'B1 Phone': b1?.phone || '',
        'B1 LinkedIn': b1?.linkedin_url || '',
        'B1 Why': targetResult.backups?.[0]?.reason || '',

        'B2 Name': b2?.full_name || targetResult.backups?.[1]?.name || '',
        'B2 Title': b2?.title || targetResult.backups?.[1]?.title || '',
        'B2 Email': b2Email,
        'B2 Status': b2Email ? b2?.email_status || 'verified' : '',
        'B2 Phone': b2?.phone || '',
        'B2 LinkedIn': b2?.linkedin_url || '',
        'B2 Why': targetResult.backups?.[1]?.reason || '',

        'B3 Name': b3?.full_name || targetResult.backups?.[2]?.name || '',
        'B3 Title': b3?.title || targetResult.backups?.[2]?.title || '',
        'B3 Email': b3Email,
        'B3 Status': b3Email ? b3?.email_status || 'verified' : '',
        'B3 Phone': b3?.phone || '',
        'B3 LinkedIn': b3?.linkedin_url || '',
        'B3 Why': targetResult.backups?.[2]?.reason || '',

        'JD': (masterJob.description || '').replace(/\s+/g, ' ').trim()
      };
      const safeRow: Record<string, string> = {};
      for (const [k, v] of Object.entries(rawRow)) {
        safeRow[k] = sanitizeCsvCell(v);
      }
      return safeRow;
    });

    const csvText = '\uFEFF' + Papa.unparse(csvRows, { quotes: true });

    await supabase
      .from('client_exports')
      .update({
        status: 'completed',
        row_count: csvRows.length,
        csv_content: csvText,
        metadata: {
          ...(exportRow.metadata || {}),
          jobCount: allJobs.length,
          jobs_count: allJobs.length,
          contacts_enriched: enrichedIds.size
        },
        completed_at: new Date().toISOString()
      })
      .eq('id', exportId);
  } catch (err: any) {
    await supabase
      .from('client_exports')
      .update({
        status: 'failed',
        error_message: err?.message || 'CSV export failed'
      })
      .eq('id', exportId);
  } finally {
    inFlightExports.delete(exportId);
  }
}
