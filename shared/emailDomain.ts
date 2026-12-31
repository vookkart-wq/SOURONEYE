import { cleanCorporateDomain } from './emailPermutations.ts';

export type EmailMatchCategory = 'current' | 'old' | 'school' | 'personal';

const PERSONAL_EMAIL_DOMAINS = new Set([
  'gmail.com',
  'googlemail.com',
  'yahoo.com',
  'ymail.com',
  'rocketmail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'icloud.com',
  'me.com',
  'mac.com',
  'aol.com',
  'proton.me',
  'protonmail.com',
  'pm.me',
  'zoho.com',
  'yandex.com',
  'yandex.ru',
  'gmx.com',
  'gmx.de',
  'gmx.net',
  'mail.com',
  'fastmail.com',
  'hey.com',
  'qq.com',
  '163.com',
  '126.com',
  'foxmail.com',
  'rediffmail.com',
  'btinternet.com',
  'comcast.net',
  'verizon.net',
  'att.net',
  'bellsouth.net',
  'cox.net',
  'sbcglobal.net',
  'web.de',
  't-online.de',
  'orange.fr',
  'free.fr',
  'laposte.net',
  'libero.it',
  'naver.com',
  'daum.net',
  'hanmail.net',
  'sina.com',
  'sina.cn',
  'inbox.com',
  'mail.ru',
  'bk.ru',
  'list.ru'
]);

const PERSONAL_DOMAIN_PREFIXES = [
  'yahoo.',
  'hotmail.',
  'outlook.',
  'live.',
  'gmx.',
  'yandex.'
];

const SCHOOL_TLD_REGEX = /(?:^|\.)(?:edu|ac)(?:\.[a-z]{2,3})?$/i;
const SCHOOL_KEYWORD_REGEX = /(?:^|\.)(?:k12\.[a-z]{2}\.us|university|univ|college|school)\b/i;

const LEGAL_SUFFIX_REGEX =
  /\b(inc|incorporated|llc|llp|ltd|limited|gmbh|ag|corp|corporation|co|company|plc|sarl|sas|bv|nv|pte|pty|sa|sl|technologies|technology|tech|robotics|labs|group|holdings)\b/gi;

export function extractEmailDomain(email?: string | null): string {
  if (!email || typeof email !== 'string') return '';
  const trimmed = email.trim().toLowerCase();
  const atIdx = trimmed.lastIndexOf('@');
  if (atIdx <= 0 || atIdx === trimmed.length - 1) return '';
  return cleanCorporateDomain(trimmed.slice(atIdx + 1), false);
}

function normalizeCompanyToken(name?: string | null): string {
  if (!name || typeof name !== 'string') return '';
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(LEGAL_SUFFIX_REGEX, ' ')
    .replace(/[^a-z0-9]/g, '')
    .trim();
}

function companyNamesMatch(a?: string | null, b?: string | null): boolean {
  const na = normalizeCompanyToken(a);
  const nb = normalizeCompanyToken(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  if (na.length >= 4 && nb.length >= 4 && (na.includes(nb) || nb.includes(na))) return true;
  return false;
}

export function domainsMatch(a: string, b: string): boolean {
  const da = cleanCorporateDomain(a, false);
  const db = cleanCorporateDomain(b, false);
  if (!da || !db) return false;
  if (da === db) return true;
  return da.endsWith(`.${db}`) || db.endsWith(`.${da}`);
}

export interface EmailDomainContext {
  companyDomain?: string | null;
  companyName?: string | null;
  rawData?: Record<string, any> | null;
}

/**
 * Collects all verified current-employer domains for a person:
 * 1. master_companies.domain (canonical domain in our DB)
 * 2. LeadOcean contact_current_experiences[].company_domain ONLY when current === true
 *    and the experience company name matches (or no DB companyName is available).
 * This avoids false mismatches on legitimate brand aliases (e.g. arixtech.com vs arix-tech.com,
 * andromedarobotics.ai vs dromeda.com.au) while still catching ex-employer / school domains.
 */
export function collectAcceptedCompanyDomains(ctx: EmailDomainContext): string[] {
  const out = new Set<string>();
  const primary = cleanCorporateDomain(ctx.companyDomain || '', true);
  if (primary) out.add(primary);

  const curExps = ctx.rawData?.contact_data?.contact_current_experiences;
  if (Array.isArray(curExps)) {
    for (const exp of curExps) {
      if (!exp || exp.current !== true) continue;
      const expDomain = cleanCorporateDomain(exp.company_domain || '', true);
      if (!expDomain) continue;
      if (!ctx.companyName || !exp.company_name || companyNamesMatch(ctx.companyName, exp.company_name)) {
        out.add(expDomain);
      }
    }
  }

  return Array.from(out);
}

export function isPersonalEmailDomain(domain: string, emailType?: string | null): boolean {
  if ((emailType || '').toLowerCase() === 'personal') return true;
  const clean = cleanCorporateDomain(domain, false);
  if (!clean) return false;
  if (PERSONAL_EMAIL_DOMAINS.has(clean)) return true;
  return PERSONAL_DOMAIN_PREFIXES.some((prefix) => {
    if (!clean.startsWith(prefix)) return false;
    // Match multi-TLD personal providers like yahoo.co.uk, hotmail.fr, outlook.de
    const rest = clean.slice(prefix.length);
    return /^[a-z]{2,3}(?:\.[a-z]{2})?$/.test(rest);
  });
}

export function isSchoolEmailDomain(domain: string, rawData?: Record<string, any> | null): boolean {
  const clean = cleanCorporateDomain(domain, false);
  if (!clean) return false;
  if (SCHOOL_TLD_REGEX.test(clean)) return true;
  if (SCHOOL_KEYWORD_REGEX.test(clean)) return true;

  // Check if domain slug matches a school name in resume_data.educations
  const edus = rawData?.resume_data?.educations;
  if (Array.isArray(edus)) {
    const label = clean.split('.')[0] || '';
    if (label.length >= 4) {
      for (const edu of edus) {
        const school = String(edu?.educational_establishment || edu?.school_name || edu?.school || '');
        const schoolNorm = school
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, ' ')
          .trim();
        if (!schoolNorm) continue;
        const compactSchool = schoolNorm.replace(/\s+/g, '');
        if (compactSchool.includes(label)) return true;
        // Match initials like "ntu" would be < 4 chars (covered by .edu.sg), so length >= 4 avoids noise
      }
    }
  }

  return false;
}

export function classifyEmailCategory(
  email?: string | null,
  ctx: EmailDomainContext = {},
  emailType?: string | null
): EmailMatchCategory {
  const domain = extractEmailDomain(email);
  if (!domain) return 'old';

  if (isPersonalEmailDomain(domain, emailType)) return 'personal';

  const accepted = collectAcceptedCompanyDomains(ctx);
  if (accepted.some((a) => domainsMatch(domain, a))) {
    return 'current';
  }

  if (isSchoolEmailDomain(domain, ctx.rawData)) return 'school';

  // If we have no current company domain on file to compare against, avoid falsely flagging corporate emails as old
  if (accepted.length === 0) return 'current';

  return 'old';
}

export function isCurrentCompanyEmail(
  email?: string | null,
  ctx: EmailDomainContext = {},
  emailType?: string | null
): boolean {
  if (!email) return false;
  return classifyEmailCategory(email, ctx, emailType) === 'current';
}

export function normalizeLeadOceanEmailStatus(rawStatus?: string | null): string {
  const s = (rawStatus || '').toLowerCase().trim();
  if (s === 'verified' || s === 'valid' || s === 'safe') return 'verified';
  if (s === 'catch_all') return 'catch_all';
  if (s === 'derived') return 'derived';
  if (s === 'not_found') return 'not_found';
  return 'unverified';
}

function statusRank(status?: string | null): number {
  const s = (status || '').toLowerCase().trim();
  if (s === 'verified' || s === 'valid' || s === 'safe') return 4;
  if (s === 'catch_all') return 3;
  if (s === 'derived') return 2;
  if (s === 'unknown' || s === 'unverified') return 1;
  return 0;
}

function typeRank(type?: string | null): number {
  const t = (type || '').toLowerCase().trim();
  if (t === 'work') return 3;
  if (t === 'work_other') return 2;
  if (t === 'personal') return 0;
  return 1;
}

export interface PickedLeadOceanEmail {
  currentEmail: string | null;
  currentEmailObj: any | null;
  currentStatus: string | null;
  hasMismatchedOnly: boolean;
}

export function pickBestCurrentLeadOceanEmail(
  contactData: Record<string, any> | null | undefined,
  ctx: EmailDomainContext
): PickedLeadOceanEmail {
  const contact = contactData || {};
  const rawEmails: any[] = Array.isArray(contact.contact_emails)
    ? contact.contact_emails
    : Array.isArray(contact.emails)
    ? contact.emails
    : [];

  const candidates = rawEmails
    .filter((e) => e && typeof e.email === 'string' && e.email.includes('@'))
    .map((e) => ({
      obj: e,
      email: e.email.trim(),
      category: classifyEmailCategory(e.email, ctx, e.type),
      sRank: statusRank(e.status),
      tRank: typeRank(e.type),
      priority: typeof e.priority === 'number' ? e.priority : 99
    }));

  const currentCandidates = candidates
    .filter((c) => c.category === 'current')
    .sort((a, b) => b.sRank - a.sRank || b.tRank - a.tRank || a.priority - b.priority);

  if (currentCandidates.length > 0) {
    const best = currentCandidates[0];
    return {
      currentEmail: best.email,
      currentEmailObj: best.obj,
      currentStatus: normalizeLeadOceanEmailStatus(best.obj?.status),
      hasMismatchedOnly: false
    };
  }

  const fallbackWorkEmail =
    typeof contact.work_email === 'string' && contact.work_email.includes('@')
      ? contact.work_email.trim()
      : null;

  if (fallbackWorkEmail && isCurrentCompanyEmail(fallbackWorkEmail, ctx, contact.email_type)) {
    return {
      currentEmail: fallbackWorkEmail,
      currentEmailObj: { email: fallbackWorkEmail, type: contact.email_type || 'work', status: contact.email_status },
      currentStatus: normalizeLeadOceanEmailStatus(contact.email_status),
      hasMismatchedOnly: false
    };
  }

  return {
    currentEmail: null,
    currentEmailObj: null,
    currentStatus: null,
    hasMismatchedOnly: candidates.length > 0 || Boolean(fallbackWorkEmail)
  };
}
