import { apiFetch, apiJson } from './apiClient';
import type { HiringTeamMember, LinkedInPost, MasterJob, Person } from '@shared/types';
import { getMaxBackupsForCompanySize, rankHiringTeamDeterministic } from '@shared/hiringTeamHeuristics';

export type AiPortalType = 'openai' | 'deepseek' | 'openrouter' | 'bitdeer' | 'deepinfra';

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

const DEFAULT_MODELS: Record<AiPortalType, string> = {
  openai: 'gpt-4o-mini',
  deepseek: 'deepseek-chat',
  openrouter: 'openai/gpt-4o-mini',
  bitdeer: 'deepseek-ai/DeepSeek-V3',
  deepinfra: 'meta-llama/Meta-Llama-3.1-70B-Instruct'
};

export async function fetchServerPortalsStatus() {
  return apiJson<Record<string, { configured: boolean; displayMask: string }>>('/api/admin/ai-portals/status');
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
    ],
    temperature: 0.4
  };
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

export async function rankHiringTeam(
  job: MasterJob,
  roster: Person[],
  companyHeadcount?: number | null,
  companyEmployeeRange?: string | null
): Promise<{ members: HiringTeamMember[]; usedAi: boolean }> {
  const maxBackups = getMaxBackupsForCompanySize(companyHeadcount, companyEmployeeRange);
  const maxMembers = 1 + maxBackups;

  // Deterministic pre-ranking & strict exclusions (EA, Recruiter, TA, out-of-function)
  const heuristic = rankHiringTeamDeterministic(job, roster, Math.max(maxMembers * 2, 8));
  if (heuristic.length === 0) {
    return { members: [], usedAi: false };
  }

  try {
    const candidates = heuristic.map((h) => ({
      person_id: h.person.id,
      name: h.person.full_name,
      title: h.person.title,
      location: h.person.location || ''
    }));

    const aiRes = await callServerAiChat({
      portal: 'openai',
      model: 'gpt-4o-mini',
      jsonMode: true,
      systemPrompt:
        'You are an executive recruitment strategist. Select the single best Hiring Manager (primary) and up to ' +
        maxBackups +
        ' backup decision-makers from the provided candidates. Exclude EAs, recruiters, and HR unless the job itself is HR. Return JSON: { "primary_id": string, "backup_ids": string[], "reasons": Record<string, string> }',
      userPrompt: JSON.stringify({
        job: {
          title: job.title,
          department: job.department,
          seniority: job.seniority_level,
          location: job.location,
          description: (job.description || '').slice(0, 1400)
        },
        candidates
      })
    });

    const parsed = JSON.parse(aiRes.content);
    const byId = new Map(heuristic.map((h) => [h.person.id, h]));
    const orderedIds = [parsed.primary_id, ...(Array.isArray(parsed.backup_ids) ? parsed.backup_ids : [])].filter(
      (id): id is string => typeof id === 'string' && byId.has(id)
    );

    const uniqueIds = Array.from(new Set(orderedIds)).slice(0, maxMembers);
    if (uniqueIds.length > 0) {
      const members: HiringTeamMember[] = uniqueIds.map((id, idx) => {
        const base = byId.get(id)!;
        return {
          ...base,
          rank: idx + 1,
          contactType: idx === 0 ? 'Hiring Manager' : 'Senior Decision-Maker',
          roleCategory: idx === 0 ? 'hiring_manager' : 'department_head',
          whyThisPerson: parsed.reasons?.[id] || base.whyThisPerson
        };
      });

      // Persist AI ranking on master_jobs
      await apiFetch(`/api/jobs/${job.id}/target-contacts`, {
        method: 'POST',
        body: JSON.stringify({
          ai_target_contacts: {
            primary: {
              person_id: members[0].person.id,
              name: members[0].person.full_name,
              title: members[0].person.title,
              role_tier: 'primary',
              rank: 1,
              reason: members[0].whyThisPerson || '',
              confidence: 'high'
            },
            backups: members.slice(1).map((m, idx) => ({
              person_id: m.person.id,
              name: m.person.full_name,
              title: m.person.title,
              role_tier: 'backup',
              rank: idx + 2,
              reason: m.whyThisPerson || '',
              confidence: 'medium'
            })),
            jd_signals_used: [job.department, job.seniority_level, job.workplace_type].filter(Boolean),
            analyzed_at: new Date().toISOString(),
            model_used: aiRes.model
          }
        })
      }).catch(() => {});

      return { members, usedAi: true };
    }
  } catch (err) {
    console.warn('[rankHiringTeam] Falling back to deterministic heuristic:', err);
  }

  return { members: heuristic.slice(0, maxMembers), usedAi: false };
}

export type PitchStrategy = 'executive_peer' | 'talent_partner' | 'candidate_intro' | 'concise_inmail';
export type PitchTone = 'direct_executive' | 'consultative' | 'concise';

export async function generateOutreachPitch(params: {
  jobTitle: string;
  jobLocation?: string;
  jobDescription?: string;
  companyName: string;
  contactName: string;
  contactTitle: string;
  posts?: LinkedInPost[];
  strategy: PitchStrategy;
  tone: PitchTone;
  candidateTeaser?: { title: string; yearsExperience: string; skills: string; pastBackground?: string };
  portal?: AiPortalType;
  model?: string;
}): Promise<{ subjectLines: string[]; body: string; followUp: string }> {
  const postContext = (params.posts || [])
    .slice(0, 3)
    .map((p) => `- (${p.timeAgo || 'recent'}) ${p.text.slice(0, 220)}`)
    .join('\n');

  const res = await callServerAiChat({
    portal: params.portal || 'openai',
    model: params.model,
    jsonMode: true,
    systemPrompt:
      'You are an elite B2B executive recruitment copywriter. Write concise, non-generic cold outreach for a recruitment agency owner pitching a hiring decision-maker on an active role. Avoid fluff ("hope this finds you well"). Return valid JSON: { "subjectLines": string[3], "body": string, "followUp": string }.',
    userPrompt: JSON.stringify({
      strategy: params.strategy,
      tone: params.tone,
      target: { name: params.contactName, title: params.contactTitle, company: params.companyName },
      role: {
        title: params.jobTitle,
        location: params.jobLocation || '',
        descriptionExcerpt: (params.jobDescription || '').slice(0, 1500)
      },
      recentLinkedInActivity: postContext || 'None available',
      candidateTeaser: params.candidateTeaser || null
    })
  });

  const parsed = JSON.parse(res.content);
  return {
    subjectLines: Array.isArray(parsed.subjectLines) ? parsed.subjectLines : [`Re: ${params.jobTitle} at ${params.companyName}`],
    body: parsed.body || '',
    followUp: parsed.followUp || ''
  };
}

export async function generatePersonalisationHooks(params: {
  jobTitle: string;
  jobDescription?: string;
  companyName: string;
  companyIndustry?: string;
  companyHeadcount?: number;
  contactName: string;
  contactTitle: string;
  posts?: LinkedInPost[];
  portal?: AiPortalType;
}): Promise<Array<{ category: 'urgency' | 'company' | 'leadership' | 'solution'; content: string }>> {
  const res = await callServerAiChat({
    portal: params.portal || 'openai',
    jsonMode: true,
    systemPrompt:
      'Generate 4 sharp 1-2 sentence B2B recruitment outreach hooks in JSON: { "hooks": [ { "category": "urgency"|"company"|"leadership"|"solution", "content": string } ] }.',
    userPrompt: JSON.stringify({
      jobTitle: params.jobTitle,
      jobDescription: (params.jobDescription || '').slice(0, 1400),
      companyName: params.companyName,
      companyIndustry: params.companyIndustry,
      companyHeadcount: params.companyHeadcount,
      contactName: params.contactName,
      contactTitle: params.contactTitle,
      recentPosts: (params.posts || []).slice(0, 2).map((p) => p.text.slice(0, 200))
    })
  });
  const parsed = JSON.parse(res.content);
  return Array.isArray(parsed.hooks) ? parsed.hooks : [];
}
