import type { HiringTeamMember, MasterJob, Person } from './types';

/**
 * Calculates dynamic max backups strictly based on company size (V1 rule):
 * - < 20 employees: 1 person total (Primary only, 0 backups)
 * - 20-50 employees: 2 persons total (1 Primary, 1 backup)
 * - 51-150 employees: 3 persons total (1 Primary, 2 backups)
 * - > 150 employees: 4 persons total (1 Primary, 3 backups)
 */
export function getMaxBackupsForCompanySize(headcount?: number | null, employeeRange?: string | null): number {
  let approx = headcount ?? 0;
  if (!approx && employeeRange) {
    const nums = employeeRange.match(/\d+/g);
    if (nums && nums.length > 0) {
      approx = parseInt(nums[nums.length - 1], 10) || 0;
    }
  }
  if (approx > 0 && approx < 20) return 0;
  if (approx > 0 && approx <= 50) return 1;
  if (approx > 0 && approx <= 150) return 2;
  return 3;
}

/**
 * Strips obvious non-decision-makers (EAs, admins, interns, junior TA/HR) before sending
 * the anonymized company roster to the AI strategist.
 */
export function sanitizeRosterForSourcingPrompt(people: Person[]): Person[] {
  const excludedTitleKeywords = [
    'executive assistant',
    'assistant to',
    'ea to',
    'administrative',
    'talent acquisition',
    'recruiter',
    'recruiting',
    'sourcer',
    'hr business partner',
    'hrbp',
    'people operations specialist',
    'hr generalist',
    'intern',
    'co-op',
    'student',
    'apprentice'
  ];

  return people.filter((p) => {
    const title = (p.title || p.standardized_title || '').toLowerCase();
    return !excludedTitleKeywords.some((bad) => title.includes(bad));
  });
}

const EXCLUDED_SUPPORT_RE =
  /\b(executive assistant|personal assistant|admin assistant|office manager|receptionist|intern|trainee|coordinator)\b/i;

const RECRUITER_TA_RE =
  /\b(recruiter|talent acquisition|sourcer|recruiting|staffing|people operations|human resources|hr\b|hrbp)\b/i;

export function isHrTargetJob(job: Pick<MasterJob, 'title' | 'department'>): boolean {
  const title = (job.title || '').toLowerCase();
  const dept = (job.department || '').toLowerCase();
  return (
    dept.includes('human resources') ||
    /\b(hr|human resources|talent acquisition|recruiter|people ops|chief people)\b/i.test(title)
  );
}

function detectJobDomain(job: Pick<MasterJob, 'title' | 'department'>): string {
  const text = `${job.title || ''} ${job.department || ''}`.toLowerCase();
  if (/\b(engineer|engineering|developer|software|devops|sre|cloud|data|ai|ml|tech|technology|architect|qa|security|cyber|it)\b/.test(text)) {
    return 'engineering';
  }
  if (/\b(sales|revenue|account executive|sdr|bdr|business development|gtm|commercial|growth)\b/.test(text)) {
    return 'sales';
  }
  if (/\b(marketing|brand|content|demand|seo|growth marketing|communications)\b/.test(text)) {
    return 'marketing';
  }
  if (/\b(product|ux|ui|design|pm)\b/.test(text)) {
    return 'product';
  }
  if (/\b(finance|accounting|controller|fp&a|audit|tax|legal|counsel|compliance)\b/.test(text)) {
    return 'finance_legal';
  }
  if (/\b(operations|supply chain|logistics|manufacturing|plant|facility|clinical|medical|nurse)\b/.test(text)) {
    return 'operations';
  }
  if (/\b(hr|human resources|talent|people|recruiting|talent acquisition)\b/.test(text)) {
    return 'hr';
  }
  return 'general';
}

function detectPersonDomain(person: Pick<Person, 'title' | 'standardized_title' | 'department'>): string {
  const text = `${person.title || ''} ${person.standardized_title || ''} ${person.department || ''}`.toLowerCase();
  if (/\b(engineer|engineering|technology|cto|cio|ciso|software|devops|data|ai|ml|it|architect)\b/.test(text)) return 'engineering';
  if (/\b(sales|revenue|cro|business development|commercial|gtm)\b/.test(text)) return 'sales';
  if (/\b(marketing|cmo|brand|growth|communications)\b/.test(text)) return 'marketing';
  if (/\b(product|cpo|design|ux|ui)\b/.test(text)) return 'product';
  if (/\b(finance|cfo|accounting|legal|counsel|compliance)\b/.test(text)) return 'finance_legal';
  if (/\b(operations|coo|supply chain|logistics|manufacturing|plant|clinical|medical)\b/.test(text)) return 'operations';
  if (/\b(hr|human resources|people|talent|chro|recruiting)\b/.test(text)) return 'hr';
  return 'general';
}

/**
 * Normalizes messy LinkedIn/LeadOcean job titles into clean standardized titles
 * (e.g. Chief Executive Officer, CTO, VP Engineering, Head of Talent, Engineering Manager, Recruiter).
 */
export function standardizeTitle(rawTitle?: string | null): string {
  const cleaned = String(rawTitle || '')
    .replace(/\s+/g, ' ')
    .replace(/\s+(?:at|@|\|)\s+[A-Z0-9].*$/i, '')
    .trim();
  if (!cleaned) return 'Decision Maker';

  const lower = cleaned.toLowerCase();

  if (/\b(co-?founder\s*(?:&|and|\/)\s*ceo|founder\s*(?:&|and|\/)\s*ceo)\b/.test(lower)) {
    return 'Founder & CEO';
  }
  if (/\b(chief executive officer|\bceo\b)\b/.test(lower)) return 'Chief Executive Officer';
  if (/\b(chief technology officer|chief technical officer|\bcto\b)\b/.test(lower)) return 'CTO';
  if (/\b(chief financial officer|\bcfo\b)\b/.test(lower)) return 'CFO';
  if (/\b(chief operating officer|\bcoo\b)\b/.test(lower)) return 'COO';
  if (/\b(chief revenue officer|\bcro\b)\b/.test(lower)) return 'CRO';
  if (/\b(chief marketing officer|\bcmo\b)\b/.test(lower)) return 'CMO';
  if (/\b(chief product officer|\bcpo\b)\b/.test(lower)) return 'CPO';
  if (/\b(chief human resources officer|chief people officer|\bchro\b)\b/.test(lower)) return 'CHRO';
  if (/\b(chief information security officer|\bciso\b)\b/.test(lower)) return 'CISO';
  if (/\b(chief information officer|\bcio\b)\b/.test(lower)) return 'CIO';

  if (/\b(co-?founder)\b/.test(lower) && !/\bceo|cto|coo|cfo\b/.test(lower)) return 'Co-Founder';
  if (/\b(founder)\b/.test(lower) && !/\bco-?founder|ceo|cto|coo|cfo\b/.test(lower)) return 'Founder';

  // VP normalization: "Vice President of Engineering" / "VP, Engineering" -> "VP Engineering"
  const vpMatch = cleaned.match(/^(?:(s|e)?vp|senior vice president|executive vice president|vice president)\s*(?:of|,|-|:)?\s*(.+)$/i);
  if (vpMatch) {
    const prefix = /^senior|svp/i.test(cleaned) ? 'SVP' : /^executive|evp/i.test(cleaned) ? 'EVP' : 'VP';
    const domain = vpMatch[2].trim();
    if (domain) return `${prefix} ${domain}`;
    return prefix;
  }

  if (/\b(head of talent acquisition|head of talent|head of recruiting|head of recruitment)\b/.test(lower)) {
    return 'Head of Talent';
  }

  const headMatch = cleaned.match(/^head\s+(?:of\s+)?(.+)$/i);
  if (headMatch && headMatch[1].trim()) {
    return `Head of ${headMatch[1].trim()}`;
  }

  if (/\b(engineering manager|software engineering manager|manager,?\s*engineering)\b/.test(lower)) {
    return 'Engineering Manager';
  }
  if (/\b(technical recruiter|tech recruiter)\b/.test(lower)) return 'Technical Recruiter';
  if (/\b(talent acquisition|recruiter|recruiting specialist)\b/.test(lower) && !/\b(director|vp|head|manager)\b/.test(lower)) {
    return 'Recruiter';
  }

  const dirMatch = cleaned.match(/^director\s*(?:of|,|-)?\s*(.+)$/i);
  if (dirMatch && dirMatch[1].trim()) {
    return `Director of ${dirMatch[1].trim()}`;
  }

  return cleaned;
}

function seniorityScore(person: Pick<Person, 'title' | 'standardized_title' | 'seniority'>): number {
  const s = `${person.seniority || ''} ${person.standardized_title || ''} ${person.title || ''}`.toLowerCase();
  if (/\b(vp|vice president|svp|evp|head of)\b/.test(s)) return 40;
  if (/\b(director|dir\.)\b/.test(s)) return 36;
  if (/\b(cto|cro|cmo|cpo|coo|cfo|chro|chief)\b/.test(s)) return 32;
  if (/\b(ceo|founder|co-founder|owner|managing partner|president)\b/.test(s)) return 26;
  if (/\b(manager|lead)\b/.test(s)) return 24;
  return 10;
}

/**
 * Deterministic Hiring Team ranking + hard exclusions (EA, Recruiter, TA, HR, out-of-function).
 * Used as a reliable fallback and pre-filter around AI ranking.
 */
export function rankHiringTeamDeterministic(
  job: Pick<MasterJob, 'title' | 'department' | 'location'>,
  roster: Person[],
  maxMembers = 5
): HiringTeamMember[] {
  const hrJob = isHrTargetJob(job);
  const jobDomain = detectJobDomain(job);
  const jobLocTokens = (job.location || '')
    .toLowerCase()
    .split(/[,/|;-]+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 2);

  const scored: Array<{ person: Person; score: number; reason: string; domainMatch: boolean }> = [];

  for (const person of roster) {
    const title = person.title || '';
    if (EXCLUDED_SUPPORT_RE.test(title)) continue;
    if (!hrJob && RECRUITER_TA_RE.test(title)) continue;

    const pDomain = detectPersonDomain(person);
    const domainMatch = jobDomain === 'general' || pDomain === jobDomain;
    const isExecGeneral = /\b(ceo|founder|co-founder|president|managing director|coo)\b/i.test(title);

    // Exclude clearly out-of-function non-executive contacts
    if (!domainMatch && !isExecGeneral && pDomain !== 'general') continue;

    let score = seniorityScore(person);
    const reasons: string[] = [];

    if (domainMatch && jobDomain !== 'general') {
      score += 45;
      reasons.push(`Direct ${jobDomain} leadership alignment`);
    } else if (isExecGeneral) {
      score += 18;
      reasons.push('Executive budget authority');
    }

    const pLoc = (person.location || '').toLowerCase();
    if (pLoc && jobLocTokens.some((tok) => pLoc.includes(tok))) {
      score += 10;
      reasons.push('Same geographic market');
    }

    if (person.work_email && person.email_status === 'verified') score += 4;
    if (person.linkedin_url) score += 2;

    scored.push({
      person,
      score,
      domainMatch,
      reason: reasons.length > 0 ? reasons.join(' · ') : `Senior stakeholder (${person.title || 'Leadership'})`
    });
  }

  scored.sort((a, b) => b.score - a.score);

  return scored.slice(0, maxMembers).map((item, idx) => ({
    person: item.person,
    rank: idx + 1,
    roleCategory: idx === 0 ? 'hiring_manager' : item.domainMatch ? 'department_head' : 'peer_influencer',
    contactType: idx === 0 ? 'Hiring Manager' : 'Senior Decision-Maker',
    score: item.score,
    confidence: item.score >= 75 ? 'High' : item.score >= 45 ? 'Medium' : 'Low',
    whyThisPerson: item.reason,
    pitchAngle: `Reach out regarding the ${job.title} mandate`
  }));
}
