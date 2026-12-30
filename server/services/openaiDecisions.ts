import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { cleanJobDescriptionForAi } from '../../shared/jobHtmlParser.ts';
import {
  SENIORITY_OPTIONS,
  EMPLOYMENT_TYPE_OPTIONS,
  WORKPLACE_OPTIONS,
  DEPARTMENT_OPTIONS,
  COUNTRY_REGION_OPTIONS
} from '../../shared/classificationOptions.ts';

export {
  SENIORITY_OPTIONS,
  EMPLOYMENT_TYPE_OPTIONS,
  WORKPLACE_OPTIONS,
  DEPARTMENT_OPTIONS,
  COUNTRY_REGION_OPTIONS
};

export const DEFAULT_DECISIONS_MODEL = 'gpt-6-luna';
export const DEFAULT_JEV_MODEL = 'jev-latest';
const RETRYABLE_HTTP_STATUS = new Set([429, 500, 502, 503, 504, 529]);

const JEV_CRITERIA = {
  seniority_level: {
    Internship: 'Student, trainee, or apprentice internship position',
    'Entry level': '0 to 2 years experience: junior, entry-level, assistant, coordinator, BDR, SDR',
    Associate: '2 to 5 years experience: mid-level individual contributor, specialist, engineer, analyst',
    'Mid-Senior level': '5 to 8 years experience: senior individual contributor, team lead, principal, staff, manager',
    Director: '8+ years experience: director, senior director, head of department',
    Executive: 'VP, C-level, CXO, Partner, President, Founder',
    'Not Applicable': 'Indeterminate or no standard seniority applies'
  },
  employment_type: {
    'Full-time': 'Standard full-time permanent position',
    'Part-time': 'Part-time schedule with reduced hours',
    Contract: 'Independent contractor, 1099, freelance, or consulting assignment',
    Temporary: 'Temporary staffing or fixed-duration contract through agency',
    Internship: 'Internship or co-op program',
    Volunteer: 'Unpaid volunteer work',
    Other: 'Other non-standard employment arrangement'
  },
  workplace_type: {
    'On-site': 'Physical presence in office or job site required all or most working days',
    Hybrid: 'Scheduled split between home/remote and physical office',
    Remote: 'Fully remote, work from home, or work from anywhere'
  },
  department: {
    'Sales & BD': 'Sales, account executive, business development, partnerships',
    'Engineering & IT': 'Software engineering, hardware, QA, DevOps, IT, cybersecurity, data engineering',
    Marketing: 'Growth, performance marketing, content, brand, product marketing, SEO',
    Product: 'Product management, UI/UX design, user research',
    Operations: 'Business operations, supply chain, customer support, logistics',
    'Human Resources': 'Recruiting, talent acquisition, people ops, HR',
    'Finance & Legal': 'Accounting, FP&A, finance, legal counsel, compliance',
    Other: 'Any other department'
  },
  country_region: {
    'United States': 'United States / USA',
    'United Kingdom': 'United Kingdom / UK / England / Scotland',
    Canada: 'Canada',
    'European Union': 'EU member states',
    India: 'India',
    'Australia / NZ': 'Australia or New Zealand',
    'Other / Global': 'Worldwide, other countries, or global remote'
  },
  min_years_experience: [
    'No prior experience required; student, trainee, or fresh entry-level (0 years)',
    '1 to 2 years of professional experience required',
    '3 to 5 years of professional experience required',
    '6 to 8 years of professional experience required',
    '9 or more years of extensive professional experience required'
  ]
} as const;

export function buildJevClassificationPayload(inputText: string, model = DEFAULT_JEV_MODEL) {
  return {
    model,
    state: inputText,
    questions: {
      seniority_level: {
        type: 'choice',
        instructions:
          'Which standard seniority level does this job belong to based on responsibilities, title, and experience required?',
        criteria: JEV_CRITERIA.seniority_level
      },
      employment_type: {
        type: 'choice',
        instructions: 'Which employment type is this role?',
        criteria: JEV_CRITERIA.employment_type
      },
      workplace_type: {
        type: 'choice',
        instructions: 'What is the workplace location policy for this position (Remote, Hybrid, or On-site)?',
        criteria: JEV_CRITERIA.workplace_type
      },
      department: {
        type: 'choice',
        instructions: 'Which business function or department does this position belong to?',
        criteria: JEV_CRITERIA.department
      },
      country_region: {
        type: 'choice',
        instructions: 'Which geographic country or region is this job located in?',
        criteria: JEV_CRITERIA.country_region
      },
      min_years_experience: {
        type: 'score',
        instructions: 'What is the minimum years of professional experience required for this role?',
        criteria: [...JEV_CRITERIA.min_years_experience]
      }
    }
  };
}

export interface JobClassificationConfidence {
  seniority: number;
  employment: number;
  workplace: number;
  department: number;
  region: number;
  experience: number;
  overall: number;
}

export interface JobClassificationOutput {
  seniority_level: string | null;
  employment_type: string | null;
  workplace_type: string | null;
  department: string | null;
  country_region: string | null;
  min_years_experience: number;
  job_function: string | null;
  industries: string | null;
  confidence: JobClassificationConfidence;
  raw: any;
}

function extractAnswerValue(ans: any): any {
  if (ans == null) return null;
  if (typeof ans === 'string' || typeof ans === 'number') return ans;
  if (ans.choice !== undefined) return ans.choice;
  if (ans.score !== undefined) return ans.score;
  return null;
}

function normalizeConfidence(val: unknown, fallback: number): number {
  if (typeof val !== 'number' && typeof val !== 'string') return fallback;
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

function extractFieldConfidence(ans: any): number {
  if (ans == null) return 0;
  if (typeof ans === 'object') {
    if (ans.confidence !== undefined) return normalizeConfidence(ans.confidence, 1);
    if (ans.choice !== undefined || ans.score !== undefined) return 1;
    return 0;
  }
  return 1;
}

function mapScoreToYears(ans: any): number {
  if (ans?.score !== undefined) {
    const s = Number(ans.score);
    if (s <= 0.4) return 0;
    if (s <= 1.4) return 1;
    if (s <= 2.2) return 3;
    if (s <= 3.2) return 6;
    return 9;
  }
  if (ans?.choice !== undefined) {
    const m: Record<string, number> = { '0': 0, '2': 2, '5': 5 };
    return m[String(ans.choice)] ?? 0;
  }
  return 0;
}

/**
 * Executes a System One / Decisions POST with 3-attempt exponential backoff + jitter
 * on HTTP 429/5xx/529 and transient network or timeout failures.
 */
async function postJsonWithRetry(
  url: string,
  label: string,
  apiKey: string,
  payload: string,
  maxRetries = 3
): Promise<{ ok: boolean; status: number; body: string }> {
  let lastStatus = 0;
  let lastBody = '';

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: payload,
        signal: controller.signal
      });
      clearTimeout(timeoutId);

      const text = await res.text();
      lastStatus = res.status;
      lastBody = text;

      if (res.ok) {
        return { ok: true, status: res.status, body: text };
      }

      if (RETRYABLE_HTTP_STATUS.has(res.status) && attempt < maxRetries - 1) {
        const backoffMs = Math.pow(2, attempt) * 1000 + Math.floor(Math.random() * 500);
        console.warn(
          `[${label}] HTTP ${res.status} on attempt ${attempt + 1}/${maxRetries}. Retrying in ${backoffMs}ms...`
        );
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }

      console.warn(`[${label}] HTTP ${res.status}:`, text.slice(0, 200));
      return { ok: false, status: res.status, body: text };
    } catch (err: any) {
      clearTimeout(timeoutId);
      if (attempt < maxRetries - 1) {
        const backoffMs = Math.pow(2, attempt) * 1000 + Math.floor(Math.random() * 500);
        console.warn(
          `[${label}] Network/timeout error on attempt ${attempt + 1}/${maxRetries} (${err?.message || 'error'}). Retrying in ${backoffMs}ms...`
        );
        await new Promise((r) => setTimeout(r, backoffMs));
        continue;
      }
      console.warn(`[${label}] Request failed after retries:`, err?.message || err);
      return { ok: false, status: lastStatus, body: lastBody };
    }
  }

  return { ok: false, status: lastStatus, body: lastBody };
}

export function parseClassificationResponse(
  rawBody: string,
  provider: 'typesafe_jev' | 'openai_decisions',
  job?: {
    job_function?: string | null;
    industries?: string | null;
    criteria?: Record<string, string> | null;
  }
): JobClassificationOutput | null {
  try {
    const parsed = JSON.parse(rawBody);
    const answersMap: Record<string, any> = {};
    if (Array.isArray(parsed.answers)) {
      for (const ans of parsed.answers) {
        if (ans?.name) answersMap[ans.name] = ans;
      }
    } else if (parsed.answers && typeof parsed.answers === 'object') {
      Object.assign(answersMap, parsed.answers);
    }

    const seniorityConf = extractFieldConfidence(answersMap.seniority_level);
    const employmentConf = extractFieldConfidence(answersMap.employment_type);
    const workplaceConf = extractFieldConfidence(answersMap.workplace_type);
    const departmentConf = extractFieldConfidence(answersMap.department);
    const regionConf = extractFieldConfidence(answersMap.country_region);
    const experienceConf = extractFieldConfidence(answersMap.min_years_experience);
    const fieldScores = [seniorityConf, employmentConf, workplaceConf, departmentConf, regionConf, experienceConf];
    const computedOverall = Number((fieldScores.reduce((a, b) => a + b, 0) / fieldScores.length).toFixed(4));
    const overallConf =
      typeof parsed.confidence === 'number'
        ? normalizeConfidence(parsed.confidence, computedOverall)
        : computedOverall;

    const confidence: JobClassificationConfidence = {
      seniority: seniorityConf,
      employment: employmentConf,
      workplace: workplaceConf,
      department: departmentConf,
      region: regionConf,
      experience: experienceConf,
      overall: overallConf
    };

    const jobFunction =
      extractAnswerValue(answersMap.job_function) ??
      job?.job_function ??
      job?.criteria?.['Job function'] ??
      null;
    const industries =
      extractAnswerValue(answersMap.industries) ??
      job?.industries ??
      job?.criteria?.['Industries'] ??
      null;

    return {
      seniority_level: extractAnswerValue(answersMap.seniority_level),
      employment_type: extractAnswerValue(answersMap.employment_type),
      workplace_type: extractAnswerValue(answersMap.workplace_type),
      department: extractAnswerValue(answersMap.department),
      country_region: extractAnswerValue(answersMap.country_region),
      min_years_experience: mapScoreToYears(answersMap.min_years_experience),
      job_function: jobFunction ? String(jobFunction) : null,
      industries: industries ? String(industries) : null,
      confidence,
      raw: { ...parsed, provider, answers: answersMap, confidence }
    };
  } catch {
    return null;
  }
}

export async function classifyJobWithDecisions(
  job: {
    title: string;
    company_name?: string | null;
    location?: string | null;
    description?: string | null;
    job_function?: string | null;
    industries?: string | null;
    criteria?: Record<string, string> | null;
  },
  options?: { model?: string; temperature?: number }
): Promise<JobClassificationOutput | null> {
  const env = getServerEnv();
  const cleanedDesc = cleanJobDescriptionForAi(job.description || '');
  const descText = cleanedDesc ? `\n\nJob Description & Requirements:\n${cleanedDesc}` : '';
  const inputText = `Job Title: ${job.title}\nCompany: ${job.company_name || 'Unknown'}\nLocation: ${job.location || 'Unknown'}${descText}`.slice(0, 4000);

  // 1. Primary: TypeSafe JEV System One when JEV_API_KEY is configured
  if (env.JEV_API_KEY) {
    const jevPayload = buildJevClassificationPayload(inputText, DEFAULT_JEV_MODEL);
    const jevRes = await postJsonWithRetry(
      'https://api.typesafe.ai/v1/systemone',
      'TypeSafeJEV',
      env.JEV_API_KEY,
      JSON.stringify(jevPayload),
      3
    );
    if (jevRes.ok) {
      const parsed = parseClassificationResponse(jevRes.body, 'typesafe_jev', job);
      if (parsed) return parsed;
    }
  }

  // 2. Fallback: OpenAI Decisions API (gpt-6-luna)
  const apiKey = env.OPENAI_API_KEY;
  if (!apiKey) return null;

  const model = options?.model || DEFAULT_DECISIONS_MODEL;
  const requestBody: Record<string, any> = {
    model,
    input: inputText,
    questions: [
      {
        name: 'seniority_level',
        instructions: 'Which standard seniority level does this job belong to based on responsibilities, title, and experience required?',
        type: 'choice',
        choices: SENIORITY_OPTIONS.map((v) => ({ value: v }))
      },
      {
        name: 'employment_type',
        instructions: 'Which employment type is this role?',
        type: 'choice',
        choices: EMPLOYMENT_TYPE_OPTIONS.map((v) => ({ value: v }))
      },
      {
        name: 'workplace_type',
        instructions: 'What is the workplace location policy for this position (Remote, Hybrid, or On-site)?',
        type: 'choice',
        choices: WORKPLACE_OPTIONS.map((v) => ({ value: v }))
      },
      {
        name: 'department',
        instructions: 'Which business function or department does this position belong to?',
        type: 'choice',
        choices: DEPARTMENT_OPTIONS.map((v) => ({ value: v }))
      },
      {
        name: 'country_region',
        instructions: 'What country or major geographic region is this position based in?',
        type: 'choice',
        choices: COUNTRY_REGION_OPTIONS.map((v) => ({ value: v }))
      },
      {
        name: 'min_years_experience',
        instructions: 'What is the minimum years of professional experience required for this role?',
        type: 'score',
        levels: [
          { label: '0 years - No prior experience required; student, trainee, or fresh entry-level' },
          { label: '1 to 2 years of professional experience required' },
          { label: '3 to 5 years of professional experience required' },
          { label: '6 to 8 years of professional experience required' },
          { label: '9 or more years of extensive professional experience required' }
        ]
      }
    ]
  };

  // Reasoning/Decisions models (o1, o3, gpt-6-luna) reject custom temperature
  if (!/o1|o3|luna/i.test(model) && options?.temperature !== undefined) {
    requestBody.temperature = options.temperature;
  }

  const res = await postJsonWithRetry(
    'https://api.openai.com/v1/decisions',
    'OpenAIDecisions',
    apiKey,
    JSON.stringify(requestBody),
    3
  );
  if (!res.ok) return null;

  return parseClassificationResponse(res.body, 'openai_decisions', job);
}

export async function classifyJobByIdOnServer(jobId: string): Promise<boolean> {
  const supabase = getServiceSupabase();
  const { data: job } = await supabase
    .from('master_jobs')
    .select('id, title, company_name, location, description, criteria, job_function, industries')
    .eq('id', jobId)
    .maybeSingle();

  if (!job || !job.description) return false;
  const cls = await classifyJobWithDecisions(job);
  if (!cls) return false;

  const updatePayload: Record<string, any> = {
    jev_classified_at: new Date().toISOString(),
    jev_raw: cls.raw,
    min_years_experience: cls.min_years_experience
  };
  if (cls.seniority_level) updatePayload.seniority_level = cls.seniority_level;
  if (cls.employment_type) updatePayload.employment_type = cls.employment_type;
  if (cls.workplace_type) updatePayload.workplace_type = cls.workplace_type;
  if (cls.department) updatePayload.department = cls.department;
  if (cls.country_region) updatePayload.country_region = cls.country_region;
  if (cls.job_function) updatePayload.job_function = cls.job_function;
  if (cls.industries) updatePayload.industries = cls.industries;

  await supabase.from('master_jobs').update(updatePayload).eq('id', job.id);
  return true;
}
