import { apiFetch, apiJson } from './apiClient';
import { supabase } from '@/lib/supabase';
import { hydrateJobOnServer } from './dataService';
import type {
  AiPortalId,
  AiPortalTier,
  AiPriorityCascadeConfig,
  AiTargetContactsResult,
  HiringTeamMember,
  MasterJob,
  Person
} from '@shared/types';
import {
  getMaxBackupsForCompanySize,
  rankHiringTeamDeterministic,
  sanitizeRosterForSourcingPrompt
} from '@shared/hiringTeamHeuristics';

export type AiPortalType = AiPortalId;

export interface AiChatResult {
  content: string;
  model: string;
  portal: AiPortalType;
}

const PORTAL_ENDPOINTS: Record<AiPortalType, string> = {
  openai: '/api/openai/v1/chat/completions',
  deepseek: '/api/deepseek/v1/chat/completions',
  openrouter: '/api/openrouter/chat/completions',
  bitdeer: '/api/bitdeer/v1/chat/completions',
  deepinfra: '/api/deepinfra/v1/openai/chat/completions'
};

export const DEFAULT_MODELS: Record<AiPortalType, string> = {
  openai: 'gpt-6-luna',
  deepseek: 'deepseek-chat',
  openrouter: 'openai/gpt-6-luna',
  bitdeer: 'deepseek-ai/DeepSeek-V3',
  deepinfra: 'deepseek-ai/DeepSeek-V4.1-Flash-1214'
};

export async function fetchServerPortalsStatus() {
  return apiJson<Record<string, { configured: boolean; displayMask: string }>>('/api/admin/ai-portals/status');
}

export async function fetchAiPriorityCascade(): Promise<
  AiPriorityCascadeConfig & { enableDeterministicFallback?: boolean; updatedAt?: string }
> {
  return apiJson('/api/admin/ai-portals/cascade');
}

export async function saveAiPriorityCascade(config: {
  tiers: AiPortalTier[];
  enableDeterministicFallback?: boolean;
}) {
  return apiJson<AiPriorityCascadeConfig & { success?: boolean; enableDeterministicFallback?: boolean }>(
    '/api/admin/ai-portals/cascade',
    {
      method: 'POST',
      body: JSON.stringify(config)
    }
  );
}

export async function testAiPortalConnection(provider: string, model?: string) {
  return apiJson<{
    ok: boolean;
    status: number;
    latencyMs: number;
    message: string;
    details?: any;
  }>('/api/admin/ai-portals/test', {
    method: 'POST',
    body: JSON.stringify({ portal: provider, ...(model ? { model } : {}) })
  });
}

export async function discoverAiPortalModels(provider: AiPortalType) {
  return apiJson<{
    ok: boolean;
    portal: AiPortalType;
    models: string[];
    error?: string;
  }>('/api/admin/ai-portals/models', {
    method: 'POST',
    body: JSON.stringify({ portal: provider })
  });
}

export async function callServerAiChat(params: {
  portal?: AiPortalType;
  model?: string;
  systemPrompt: string;
  userPrompt: string;
  jsonMode?: boolean;
}): Promise<AiChatResult> {
  const portal = params.portal || 'openai';
  const model = params.model || DEFAULT_MODELS[portal];
  const endpoint = PORTAL_ENDPOINTS[portal];

  const body: Record<string, any> = {
    model,
    messages: [
      { role: 'system', content: params.systemPrompt },
      { role: 'user', content: params.userPrompt }
    ]
  };

  // Reasoning models (gpt-6-luna, o1, o3) reject custom temperature
  if (!/o1|o3|luna/i.test(model)) {
    body.temperature = 0.2;
  }
  if (params.jsonMode) {
    body.response_format = { type: 'json_object' };
  }

  const res = await apiFetch(endpoint, {
    method: 'POST',
    body: JSON.stringify(body)
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`AI provider ${portal} error (${res.status}): ${errText.slice(0, 200)}`);
  }

  const json = await res.json();
  const content = json.choices?.[0]?.message?.content || '';
  return { content, model, portal };
}

export const DEFAULT_SOURCING_SYSTEM_PROMPT = `You are an elite executive headhunter and recruitment search firm strategist.
Your sole mission is to help a recruitment agency owner win client business by identifying the ECONOMIC BUYER (Hiring Authority) at a target company who has the executive authority and budget to sanction an external recruitment agency to fulfill an open vacancy.

CORE AGENCY RECRUITMENT LOGIC & ROLE AWARENESS:
- NEVER RECOMMEND PEERS: DO NOT choose employees holding the same or peer job title as the vacancy (e.g. if the vacancy is "Senior Project Manager", NEVER select another "Senior Project Manager").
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

const CUSTOM_SOURCING_PROMPT_KEY = 'souroneye_custom_sourcing_prompt';

export function getCustomSourcingPrompt(clientId?: string | null): string {
  if (typeof window !== 'undefined') {
    const key = clientId ? `${CUSTOM_SOURCING_PROMPT_KEY}_${clientId}` : CUSTOM_SOURCING_PROMPT_KEY;
    const saved = localStorage.getItem(key) || localStorage.getItem(CUSTOM_SOURCING_PROMPT_KEY);
    if (saved && saved.trim()) {
      return saved;
    }
  }
  return DEFAULT_SOURCING_SYSTEM_PROMPT;
}

export function saveCustomSourcingPrompt(prompt: string, clientId?: string | null): void {
  if (typeof window !== 'undefined') {
    const key = clientId ? `${CUSTOM_SOURCING_PROMPT_KEY}_${clientId}` : CUSTOM_SOURCING_PROMPT_KEY;
    localStorage.setItem(key, prompt);
    if (!clientId) {
      localStorage.setItem(CUSTOM_SOURCING_PROMPT_KEY, prompt);
    }
  }
}

export function resetCustomSourcingPrompt(clientId?: string | null): void {
  if (typeof window !== 'undefined') {
    const key = clientId ? `${CUSTOM_SOURCING_PROMPT_KEY}_${clientId}` : CUSTOM_SOURCING_PROMPT_KEY;
    localStorage.removeItem(key);
    if (!clientId) {
      localStorage.removeItem(CUSTOM_SOURCING_PROMPT_KEY);
    }
  }
}

export function isCustomSourcingPromptActive(clientId?: string | null): boolean {
  if (typeof window !== 'undefined') {
    const key = clientId ? `${CUSTOM_SOURCING_PROMPT_KEY}_${clientId}` : CUSTOM_SOURCING_PROMPT_KEY;
    const saved = localStorage.getItem(key) || localStorage.getItem(CUSTOM_SOURCING_PROMPT_KEY);
    return Boolean(saved && saved.trim() && saved.trim() !== DEFAULT_SOURCING_SYSTEM_PROMPT.trim());
  }
  return false;
}

function hydrateCachedTargetMembers(
  cached: AiTargetContactsResult,
  byIdAll: Map<string, Person>,
  jobTitle: string
): HiringTeamMember[] {
  const list = [cached.primary, ...(cached.backups || [])].filter(
    (c): c is NonNullable<typeof c> => Boolean(c && byIdAll.has(c.person_id))
  );
  return list.map((c, idx) => ({
    person: byIdAll.get(c.person_id)!,
    rank: idx + 1,
    roleCategory: idx === 0 ? 'hiring_manager' : 'department_head',
    contactType: idx === 0 ? 'Hiring Manager' : 'Senior Decision-Maker',
    confidence: c.confidence === 'high' ? 'High' : c.confidence === 'low' ? 'Low' : 'Medium',
    whyThisPerson: c.reason,
    pitchAngle: `Reach out regarding the ${jobTitle} mandate`
  }));
}

export async function rankHiringTeam(
  job: MasterJob,
  roster: Person[],
  companyHeadcount?: number | null,
  companyEmployeeRange?: string | null,
  forceRefresh = false,
  options?: { customPrompt?: string | null; clientId?: string | null }
): Promise<{
  members: HiringTeamMember[];
  usedAi: boolean;
  modelUsed?: string;
  aiError?: string;
  savedTargetContacts?: AiTargetContactsResult;
}> {
  const byIdAll = new Map<string, Person>();
  for (const p of roster) {
    byIdAll.set(p.id, p);
    if (p.ai_ark_id) byIdAll.set(p.ai_ark_id, p);
  }
  let activeJob = { ...job };

  // 1. Check in-memory and Supabase DB cached AI selection strictly once per job (unless Re-analyze clicked)
  if (!forceRefresh) {
    const memoryCached = activeJob.ai_target_contacts || activeJob.jev_raw?.ai_target_contacts;
    if (memoryCached?.primary) {
      const members = hydrateCachedTargetMembers(memoryCached, byIdAll, activeJob.title);
      if (members.length > 0) {
        return {
          members,
          usedAi: true,
          modelUsed: memoryCached.model_used || 'gpt-6-luna',
          savedTargetContacts: memoryCached
        };
      }
    }

    if (activeJob.id && !activeJob.id.startsWith('company-')) {
      try {
        const { data: dbJob } = await supabase
          .from('master_jobs')
          .select('id, description, ai_target_contacts, jev_raw')
          .eq('id', activeJob.id)
          .maybeSingle();

        if (dbJob?.description && !activeJob.description) {
          activeJob.description = dbJob.description;
        }
        const dbCached = (dbJob?.ai_target_contacts || dbJob?.jev_raw?.ai_target_contacts) as
          | AiTargetContactsResult
          | undefined;
        if (dbCached?.primary) {
          const members = hydrateCachedTargetMembers(dbCached, byIdAll, activeJob.title);
          if (members.length > 0) {
            return {
              members,
              usedAi: true,
              modelUsed: dbCached.model_used || 'gpt-6-luna',
              savedTargetContacts: dbCached
            };
          }
        }
      } catch {
        // Proceed cleanly to live AI analysis
      }
    }
  }

  // 2. Ensure Job Description is hydrated before calling GPT-6 Luna
  if ((!activeJob.description || activeJob.description.trim().length < 40) && activeJob.id && !activeJob.id.startsWith('company-')) {
    try {
      const hydrated = await hydrateJobOnServer(activeJob.id);
      if (hydrated) activeJob = { ...activeJob, ...hydrated };
    } catch {
      // Non-blocking fallback
    }
  }

  const maxBackups = getMaxBackupsForCompanySize(companyHeadcount, companyEmployeeRange);
  const maxMembers = 1 + maxBackups;

  // 3. Send anonymized company roster ([id: uuid] Title | Location) + full JD to GPT-6 Luna
  const sanitized = sanitizeRosterForSourcingPrompt(roster);
  const candidatesForPrompt = (sanitized.length > 0 ? sanitized : roster).slice(0, 1000);
  if (candidatesForPrompt.length === 0) {
    return { members: [], usedAi: false };
  }

  const rosterLines = candidatesForPrompt
    .map((c) => `[id: ${c.id}] Title: ${c.title || 'Team Member'}${c.location ? ` | ${c.location}` : ''}`)
    .join('\n');

  const sizeRule =
    maxBackups === 0
      ? '(Company size is under 20: select ONLY 1 primary hiring authority, leave backups as an empty array [])'
      : `(Select 1 Primary and up to ${maxBackups} ranked backups based on company size; total up to ${maxMembers} decision-makers)`;

  let rawPrompt = options?.customPrompt?.trim() || '';
  if (!rawPrompt && options?.clientId) {
    try {
      const { data: cl } = await supabase
        .from('clients')
        .select('ai_settings')
        .eq('id', options.clientId)
        .maybeSingle();
      if (cl?.ai_settings?.sourcing_prompt && typeof cl.ai_settings.sourcing_prompt === 'string') {
        rawPrompt = cl.ai_settings.sourcing_prompt;
      }
    } catch {
      // Fallback cleanly to local/default prompt
    }
  }
  if (!rawPrompt) {
    rawPrompt = getCustomSourcingPrompt(options?.clientId);
  }

  const systemPrompt = rawPrompt.includes('{{MAX_BACKUPS}}')
    ? rawPrompt.replace(/\{\{MAX_BACKUPS\}\}/g, String(maxBackups))
    : `${rawPrompt}\n\n${sizeRule}`;

  const userPrompt = `JOB TITLE: ${activeJob.title}
COMPANY: ${activeJob.company_name || 'Target Company'}
JOB LOCATION: ${activeJob.location || 'Not specified'}
DEPARTMENT: ${activeJob.department || 'Not specified'}
SENIORITY: ${activeJob.seniority_level || 'Not specified'}
WORKPLACE: ${activeJob.workplace_type || 'Not specified'}

JOB DESCRIPTION:
"""
${(activeJob.description || '').slice(0, 3500)}
"""

ANONYMOUS COMPANY ROSTER:
"""
${rosterLines}
"""`;

  try {
    let cascadeTiers: Array<{ portal: AiPortalType; model: string }> = [
      { portal: 'deepinfra', model: 'deepseek-ai/DeepSeek-V4.1-Flash-1214' },
      { portal: 'openai', model: 'gpt-6-luna' }
    ];
    try {
      const activeRes = await apiJson<{ tiers: Array<{ portal: AiPortalType; model: string; priority: number }> }>(
        '/api/ai-portals/active-tiers'
      );
      if (Array.isArray(activeRes?.tiers) && activeRes.tiers.length > 0) {
        cascadeTiers = activeRes.tiers.map((t) => ({
          portal: t.portal,
          model: t.model || DEFAULT_MODELS[t.portal]
        }));
      }
    } catch {
      // Fallback cleanly to default DeepInfra -> OpenAI order
    }

    let aiRes: AiChatResult | null = null;
    let lastCascadeErr: any = null;
    for (const tier of cascadeTiers) {
      try {
        aiRes = await callServerAiChat({
          portal: tier.portal,
          model: tier.model,
          jsonMode: true,
          systemPrompt,
          userPrompt
        });
        if (aiRes?.content) break;
      } catch (tierErr: any) {
        lastCascadeErr = tierErr;
        console.warn(`[rankHiringTeam] Tier ${tier.portal}/${tier.model} failed, trying next...`, tierErr?.message);
      }
    }
    if (!aiRes?.content) {
      throw lastCascadeErr || new Error('All configured AI cascade tiers failed');
    }

    const cleanedJson = aiRes.content.replace(/```json/gi, '').replace(/```/g, '').trim();
    const parsed = JSON.parse(cleanedJson);
    const picked: Array<{
      person_id: string;
      reason?: string;
      confidence?: string;
      tier: 'primary' | 'backup';
    }> = [];

    if (parsed?.primary?.person_id && byIdAll.has(parsed.primary.person_id)) {
      picked.push({
        person_id: parsed.primary.person_id,
        reason: parsed.primary.reason,
        confidence: parsed.primary.confidence,
        tier: 'primary'
      });
    }
    if (Array.isArray(parsed?.backups)) {
      for (const b of parsed.backups) {
        if (b?.person_id && byIdAll.has(b.person_id) && !picked.some((p) => p.person_id === b.person_id)) {
          picked.push({
            person_id: b.person_id,
            reason: b.reason,
            confidence: b.confidence,
            tier: 'backup'
          });
        }
      }
    }

    const finalPicked = picked.slice(0, maxMembers);
    if (finalPicked.length > 0) {
      const members: HiringTeamMember[] = finalPicked.map((item, idx) => ({
        person: byIdAll.get(item.person_id)!,
        rank: idx + 1,
        roleCategory: idx === 0 ? 'hiring_manager' : 'department_head',
        contactType: idx === 0 ? 'Hiring Manager' : 'Senior Decision-Maker',
        confidence: item.confidence === 'high' ? 'High' : item.confidence === 'low' ? 'Low' : 'Medium',
        whyThisPerson: item.reason || 'Selected by AI Hiring Authority Strategist',
        pitchAngle: `Reach out regarding the ${activeJob.title} mandate`
      }));

      const savedTargetContacts: AiTargetContactsResult = {
        primary: {
          person_id: members[0].person.id,
          name: members[0].person.full_name,
          title: members[0].person.title,
          location: members[0].person.location,
          role_tier: 'primary',
          rank: 1,
          reason: members[0].whyThisPerson || '',
          confidence: members[0].confidence === 'High' ? 'high' : members[0].confidence === 'Low' ? 'low' : 'medium'
        },
        backups: members.slice(1).map((m, idx) => ({
          person_id: m.person.id,
          name: m.person.full_name,
          title: m.person.title,
          location: m.person.location,
          role_tier: 'backup',
          rank: idx + 2,
          reason: m.whyThisPerson || '',
          confidence: m.confidence === 'High' ? 'high' : m.confidence === 'Low' ? 'low' : 'medium'
        })),
        jd_signals_used: [activeJob.department, activeJob.seniority_level, activeJob.workplace_type].filter(
          (v): v is string => Boolean(v)
        ),
        analyzed_at: new Date().toISOString(),
        model_used: aiRes.model,
        used_ai: true
      };

      await apiFetch(`/api/jobs/${activeJob.id}/target-contacts`, {
        method: 'POST',
        body: JSON.stringify({ ai_target_contacts: savedTargetContacts })
      }).catch(() => {});

      return { members, usedAi: true, modelUsed: aiRes.model, savedTargetContacts };
    }
  } catch (err: any) {
    console.warn('[rankHiringTeam] GPT-6 Luna call failed, falling back to heuristic:', err);
    const fallback = rankHiringTeamDeterministic(activeJob, roster, maxMembers);
    return { members: fallback, usedAi: false, aiError: err?.message || 'AI request failed' };
  }

  const fallback = rankHiringTeamDeterministic(activeJob, roster, maxMembers);
  return { members: fallback, usedAi: false, aiError: 'AI returned no matching person IDs' };
}
