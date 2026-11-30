import https from 'https';
import { getServerEnv } from '../env.ts';
import { getServiceSupabase } from '../db.ts';
import { cleanJobDescriptionForAi } from '../../shared/jobHtmlParser.ts';

export const SENIORITY_OPTIONS = [
  'Internship',
  'Entry level',
  'Associate',
  'Mid-Senior level',
  'Director',
  'Executive',
  'Not Applicable'
] as const;

export const EMPLOYMENT_TYPE_OPTIONS = [
  'Full-time',
  'Part-time',
  'Contract',
  'Temporary',
  'Internship',
  'Volunteer',
  'Other'
] as const;

export const WORKPLACE_OPTIONS = ['On-site', 'Hybrid', 'Remote'] as const;

export const DEPARTMENT_OPTIONS = [
  'Sales & BD',
  'Engineering & IT',
  'Marketing',
  'Product',
  'Operations',
  'Human Resources',
  'Finance & Legal',
  'Other'
] as const;

export const COUNTRY_REGION_OPTIONS = [
  'United States',
  'United Kingdom',
  'Canada',
  'European Union',
  'India',
  'Australia / NZ',
  'Other / Global'
] as const;

export interface JobClassificationOutput {
  seniority_level: string | null;
  employment_type: string | null;
  workplace_type: string | null;
  department: string | null;
  country_region: string | null;
  min_years_experience: number;
  raw: any;
}

function extractAnswerValue(ans: any): any {
  if (ans == null) return null;
  if (typeof ans === 'string' || typeof ans === 'number') return ans;
  if (ans.choice !== undefined) return ans.choice;
  if (ans.score !== undefined) return ans.score;
  return null;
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

export async function classifyJobWithDecisions(job: {
  title: string;
  company_name?: string | null;
  location?: string | null;
  description?: string | null;
}): Promise<JobClassificationOutput | null> {
  const apiKey = getServerEnv().OPENAI_API_KEY;
  if (!apiKey) return null;

  const cleanedDesc = cleanJobDescriptionForAi(job.description || '');
  const descText = cleanedDesc ? `\n\nJob Description & Requirements:\n${cleanedDesc}` : '';
  const inputText = `Job Title: ${job.title}\nCompany: ${job.company_name || 'Unknown'}\nLocation: ${job.location || 'Unknown'}${descText}`.slice(0, 4000);

  const payload = JSON.stringify({
    model: 'gpt-6-luna',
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
  });

  return new Promise((resolve) => {
    const req = https.request(
      {
        hostname: 'api.openai.com',
        port: 443,
        path: '/v1/decisions',
        method: 'POST',
        timeout: 20_000,
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`,
          'Content-Length': Buffer.byteLength(payload)
        }
      },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => {
          if ((res.statusCode || 500) >= 400) {
            console.warn(`[OpenAIDecisions] HTTP ${res.statusCode}:`, data.slice(0, 200));
            resolve(null);
            return;
          }
          try {
            const parsed = JSON.parse(data);
            const answersMap: Record<string, any> = {};
            if (Array.isArray(parsed.answers)) {
              for (const ans of parsed.answers) {
                if (ans?.name) answersMap[ans.name] = ans;
              }
            } else if (parsed.answers && typeof parsed.answers === 'object') {
              Object.assign(answersMap, parsed.answers);
            }

            resolve({
              seniority_level: extractAnswerValue(answersMap.seniority_level),
              employment_type: extractAnswerValue(answersMap.employment_type),
              workplace_type: extractAnswerValue(answersMap.workplace_type),
              department: extractAnswerValue(answersMap.department),
              country_region: extractAnswerValue(answersMap.country_region),
              min_years_experience: mapScoreToYears(answersMap.min_years_experience),
              raw: { ...parsed, answers: answersMap }
            });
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
}

export async function classifyJobByIdOnServer(jobId: string): Promise<boolean> {
  const supabase = getServiceSupabase();
  const { data: job } = await supabase
    .from('master_jobs')
    .select('id, title, company_name, location, description')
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

  await supabase.from('master_jobs').update(updatePayload).eq('id', job.id);
  return true;
}
