import type { MasterJob, Person } from './types';
import { classifyEmailCategory, type EmailMatchCategory } from './emailDomain';

export interface ParsedDossierExperience {
  title: string;
  company: string;
  companyLogo?: string;
  companyUrl?: string;
  startDate?: string;
  endDate?: string;
  location?: string;
  seniority?: string;
  description?: string;
  isCurrent?: boolean;
}

export interface ParsedDossierEducation {
  schoolName: string;
  degreeName?: string;
  fieldOfStudy?: string;
  startDate?: string;
  endDate?: string;
  logo?: string;
  schoolUrl?: string;
  grade?: string;
  description?: string;
}

export interface ParsedDossierCertification {
  name: string;
  authority?: string;
  date?: string;
  url?: string;
  logo?: string;
  licenseNumber?: string;
}

export interface ParsedDossierAward {
  title: string;
  issuer?: string;
  date?: string;
  description?: string;
}

export interface ParsedDossierProject {
  title: string;
  description?: string;
  startDate?: string;
  endDate?: string;
  url?: string;
  contributorsCount?: number;
}

export interface ParsedDossierPublication {
  name: string;
  publisher?: string;
  date?: string;
  url?: string;
  authors?: string[];
}

export interface ParsedDossierCourse {
  name: string;
  number?: string;
}

export interface ParsedDossierVolunteerExperience {
  role: string;
  company: string;
  cause?: string;
  startDate?: string;
  endDate?: string;
  description?: string;
}

export interface ParsedDossierOrganization {
  name: string;
  position?: string;
  startDate?: string;
  endDate?: string;
}

export interface ParsedDossierPatent {
  title: string;
  issuer?: string;
  number?: string;
  date?: string;
  url?: string;
  description?: string;
}

export interface ParsedDossierLanguage {
  name: string;
  proficiency?: string;
}

export interface ParsedDossierEmail {
  email: string;
  type?: string;
  status?: string;
  category?: EmailMatchCategory;
}

export interface ParsedDossierPhone {
  phone: string;
  type?: string;
}

export interface ParsedCompanyIntel {
  name?: string;
  domain?: string;
  website?: string;
  logo?: string;
  industry?: string;
  employeeRange?: string;
  headcount?: number;
  headquarters?: string;
  description?: string;
  linkedinUrl?: string;
  crunchbaseUrl?: string;
  foundedYear?: number;
  revenue?: string;
  itSpend?: number;
  totalFunding?: number;
  ipoTicker?: string;
  headcountGrowth?: {
    oneMonth?: number;
    threeMonths?: number;
    sixMonths?: number;
    oneYear?: number;
    twoYears?: number;
  };
  techStack?: Array<{ name: string; category?: string }>;
  acquisitions?: Array<{
    name: string;
    price?: number;
    announcedAt?: string;
    role?: string;
  }>;
  globalLocations?: string[];
}

export interface ParsedPersonDossier {
  headline?: string;
  department?: string;
  summary?: string;
  avatarUrl?: string;
  bannerUrl?: string;
  connectionsCount?: number;
  followersCount?: number;
  careerStartDate?: string;
  roleTenureStartDate?: string;
  companyTenureStartDate?: string;
  isDecisionMaker: boolean;
  isVerifiedBadge: boolean;
  isPremium: boolean;
  isHiring: boolean;
  isCreator: boolean;
  isOpenToWork: boolean;
  emails: ParsedDossierEmail[];
  phones: ParsedDossierPhone[];
  experiences: ParsedDossierExperience[];
  educations: ParsedDossierEducation[];
  certifications: ParsedDossierCertification[];
  awards: ParsedDossierAward[];
  projects: ParsedDossierProject[];
  publications: ParsedDossierPublication[];
  courses: ParsedDossierCourse[];
  volunteerExperiences: ParsedDossierVolunteerExperience[];
  organizations: ParsedDossierOrganization[];
  patents: ParsedDossierPatent[];
  skills: string[];
  languages: string[];
  languagesDetailed: ParsedDossierLanguage[];
  company: ParsedCompanyIntel;
}

function fmtYearMonth(val?: string | null): string | undefined {
  if (!val || typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed.slice(0, 7);
  return trimmed;
}

function formatRevenueString(raw?: unknown): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const str = String(raw).trim();
  if (!str) return undefined;
  if (str.includes('-')) {
    const parts = str.split('-').map((p) => Number(p.trim()));
    if (parts.length === 2 && !isNaN(parts[0]) && !isNaN(parts[1])) {
      const fmt = (n: number) => {
        if (n >= 1e9) return `$${(n / 1e9).toFixed(0)}B`;
        if (n >= 1e6) return `$${(n / 1e6).toFixed(0)}M`;
        if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}k`;
        return `$${n}`;
      };
      return `${fmt(parts[0])} - ${fmt(parts[1])}`;
    }
  }
  const n = Number(str);
  if (!isNaN(n)) {
    if (n >= 1e9) return `$${(n / 1e9).toFixed(1)}B`;
    if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
    if (n >= 1e3) return `$${(n / 1e3).toFixed(0)}k`;
    return `$${n}`;
  }
  return str.startsWith('$') ? str : `$${str}`;
}

function parseNumberOrUndefined(val: unknown): number | undefined {
  if (typeof val === 'number' && !isNaN(val)) return val;
  if (typeof val === 'string' && val.trim()) {
    const n = Number(val.trim());
    if (!isNaN(n)) return n;
  }
  return undefined;
}

const HEADLINE_STOPWORDS = new Set([
  'at',
  'bei',
  'of',
  'the',
  'and',
  'for',
  'in',
  'a',
  'an',
  'to',
  'de',
  'en',
  'y',
  'inc',
  'llc',
  'ltd',
  'gmbh',
  'ag',
  'corp',
  'corporation',
  'co',
  'company'
]);

function tokenizeHeadlineText(val?: string | null): string[] {
  if (!val || typeof val !== 'string') return [];
  return val
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t && !HEADLINE_STOPWORDS.has(t));
}

export function isHeadlineMeaningfullyDifferent(
  headline?: string | null,
  title?: string | null,
  companyName?: string | null
): boolean {
  const cleanHl = (headline || '').trim();
  if (!cleanHl) return false;
  const hlTokens = tokenizeHeadlineText(cleanHl);
  if (hlTokens.length === 0) return false;

  const titleTokens = tokenizeHeadlineText(title);
  const companyTokens = new Set(tokenizeHeadlineText(companyName));
  if (titleTokens.length === 0) return true;

  const isCovered = (tok: string): boolean => {
    if (companyTokens.has(tok)) return true;
    return titleTokens.some(
      (tt) =>
        tt === tok ||
        (tok.length >= 4 && tt.length >= 4 && (tok.startsWith(tt) || tt.startsWith(tok)))
    );
  };

  return hlTokens.some((tok) => !isCovered(tok));
}

export function isRealFullDossier(personOrRaw?: Person | Record<string, any> | null): boolean {
  if (!personOrRaw || typeof personOrRaw !== 'object') return false;

  const isPersonRow =
    'raw_data' in personOrRaw ||
    'work_email' in personOrRaw ||
    'company_id' in personOrRaw ||
    'full_name' in personOrRaw;

  const person = isPersonRow ? (personOrRaw as Person) : null;
  const raw = isPersonRow ? (personOrRaw as Person).raw_data : personOrRaw;

  if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) return false;

  const fullName = person?.full_name || raw.profile_data?.profile_full_name || raw.profile?.full_name || '';
  const lastName = person?.last_name || raw.profile_data?.profile_last_name || raw.profile?.last_name || '';
  if (fullName.includes('*') || lastName.includes('*')) return false;

  const hasLoResumeExperiences =
    Array.isArray(raw.resume_data?.experiences) && raw.resume_data.experiences.length > 0;
  const hasLoEducations =
    (Array.isArray(raw.resume_data?.educations) && raw.resume_data.educations.length > 0) ||
    (Array.isArray(raw.profile_data?.profile_educations) && raw.profile_data.profile_educations.length > 0) ||
    (Array.isArray(raw.profile_data?.educations) && raw.profile_data.educations.length > 0) ||
    (Array.isArray(raw.educations) && raw.educations.length > 0);
  const hasLoSkills =
    (Array.isArray(raw.resume_data?.r_skills) && raw.resume_data.r_skills.length > 0) ||
    (Array.isArray(raw.profile_data?.profile_expertises) && raw.profile_data.profile_expertises.length > 0) ||
    (Array.isArray(raw.profile_data?.skills) && raw.profile_data.skills.length > 0) ||
    (Array.isArray(raw.skills) && raw.skills.length > 0);
  const hasLoEnrichedEmails =
    Array.isArray(raw.contact_data?.contact_emails) && raw.contact_data.contact_emails.length > 0;
  const hasLegacyPositions =
    Array.isArray(raw.position_groups) && raw.position_groups.length > 0;

  const hasProfileContent =
    hasLoResumeExperiences || hasLoEducations || hasLoSkills || hasLoEnrichedEmails || hasLegacyPositions;

  if (!person) {
    return hasProfileContent;
  }

  const settledEmail =
    Boolean(person.work_email) ||
    person.email_status === 'verified' ||
    person.email_status === 'catch_all' ||
    person.email_status === 'not_found' ||
    Boolean(raw.permutation_attempted);

  return hasProfileContent && settledEmail;
}

export function parsePersonDossier(person: Person, contextJob?: MasterJob | null): ParsedPersonDossier {
  const raw = person.raw_data || {};
  const prof = raw.profile_data || {};
  const contact = raw.contact_data || {};
  const resume = raw.resume_data || {};
  const legacyProfile = raw.profile || {};
  const badges: string[] = Array.isArray(raw.profileBadge)
    ? raw.profileBadge
    : Array.isArray(legacyProfile.profileBadge)
    ? legacyProfile.profileBadge
    : Array.isArray(prof.profile_badges)
    ? prof.profile_badges
    : [];
  const memberBadges = raw.member_badges || prof.member_badges || {};

  // Emails (classified against current company domain; current-domain emails sorted first)
  const emailCtx = {
    companyDomain:
      person.company_domain ||
      raw.company?.link?.domain ||
      contextJob?.company_domain ||
      null,
    companyName:
      person.company_name ||
      raw.company?.summary?.name ||
      raw.company?.name ||
      contextJob?.company_name ||
      null,
    rawData: raw
  };
  const emailList: ParsedDossierEmail[] = [];
  const seenEmails = new Set<string>();
  const pushEmail = (addr: string, type?: string, status?: string) => {
    const clean = String(addr || '').trim();
    if (!clean || !clean.includes('@')) return;
    const key = clean.toLowerCase();
    if (seenEmails.has(key)) return;
    seenEmails.add(key);
    emailList.push({
      email: clean,
      type,
      status,
      category: classifyEmailCategory(clean, emailCtx, type)
    });
  };
  if (person.work_email) {
    pushEmail(person.work_email, 'work', person.email_status || 'verified');
  }
  const loEmails: any[] = Array.isArray(contact.contact_emails)
    ? contact.contact_emails
    : Array.isArray(contact.emails)
    ? contact.emails
    : [];
  for (const e of loEmails) {
    pushEmail(String(e?.email || ''), e?.type, e?.status);
  }
  if (Array.isArray(raw.email?.output)) {
    for (const e of raw.email.output) {
      pushEmail(String(e?.address || ''), 'work', e?.status?.toLowerCase());
    }
  }
  const categoryOrder: Record<EmailMatchCategory, number> = {
    current: 0,
    old: 1,
    school: 2,
    personal: 3
  };
  emailList.sort(
    (a, b) => (categoryOrder[a.category || 'old'] ?? 1) - (categoryOrder[b.category || 'old'] ?? 1)
  );

  // Phones
  const phoneList: ParsedDossierPhone[] = [];
  const seenPhones = new Set<string>();
  if (person.phone) {
    seenPhones.add(person.phone);
    phoneList.push({ phone: person.phone, type: 'mobile' });
  }
  const loPhones: any[] = Array.isArray(contact.contact_phones)
    ? contact.contact_phones
    : Array.isArray(contact.phones)
    ? contact.phones
    : [];
  for (const p of loPhones) {
    const num = String(typeof p === 'string' ? p : p?.phone || p?.number || '').trim();
    if (!num || seenPhones.has(num)) continue;
    seenPhones.add(num);
    phoneList.push({ phone: num, type: typeof p === 'object' ? p?.type : undefined });
  }

  // Experiences: combine current LeadOcean experiences + resume_data.experiences
  const experiences: ParsedDossierExperience[] = [];
  const seenExp = new Set<string>();

  const currentExps: any[] = Array.isArray(contact.contact_current_experiences)
    ? contact.contact_current_experiences
    : [];
  const primaryCur = currentExps[0] || {};

  for (const exp of currentExps) {
    const title = exp.job_title || exp.title || '';
    const company = exp.company_name || person.company_name || '';
    if (!title && !company) continue;
    const key = `${title.toLowerCase()}|${company.toLowerCase()}`;
    seenExp.add(key);
    experiences.push({
      title: title || 'Role',
      company: company || 'Company',
      companyLogo: exp.company_logo_url || exp.company_logo || exp.company?.logo?.source || undefined,
      companyUrl: exp.company_social_links?.linkedin?.url || exp.company_url || exp.company?.url || undefined,
      startDate: fmtYearMonth(exp.start_date),
      endDate: exp.current ? 'Present' : fmtYearMonth(exp.end_date),
      location: exp.company_address || undefined,
      seniority: exp.job_seniority?.job_level || undefined,
      description: exp.description || undefined,
      isCurrent: Boolean(exp.current)
    });
  }

  const resumeExps: any[] = Array.isArray(resume.experiences)
    ? resume.experiences
    : Array.isArray(prof.experiences)
    ? prof.experiences
    : [];
  for (let i = 0; i < resumeExps.length; i++) {
    const exp = resumeExps[i];
    const title = exp.job_title || exp.title || '';
    const company = exp.company_name || exp.company || '';
    if (!title && !company) continue;
    const key = `${title.toLowerCase()}|${company.toLowerCase()}`;
    if (seenExp.has(key)) continue;
    seenExp.add(key);
    const isCur = Boolean(exp.current || (!exp.end_date && i === 0));
    const matchingCur =
      isCur && primaryCur.company_name?.toLowerCase() === company.toLowerCase() ? primaryCur : null;
    experiences.push({
      title: title || 'Role',
      company: company || 'Company',
      companyLogo:
        exp.company_logo_url ||
        exp.company_logo ||
        matchingCur?.company_logo_url ||
        exp.company?.logo?.source ||
        undefined,
      companyUrl:
        exp.company_social_links?.linkedin?.url ||
        exp.company_url ||
        matchingCur?.company_social_links?.linkedin?.url ||
        undefined,
      startDate: fmtYearMonth(exp.start_date),
      endDate: isCur ? 'Present' : fmtYearMonth(exp.end_date),
      location: exp.company_address || exp.location || matchingCur?.company_address || undefined,
      seniority: exp.job_seniority?.job_level || undefined,
      description: exp.description || undefined,
      isCurrent: isCur
    });
  }

  if (experiences.length === 0 && Array.isArray(raw.position_groups)) {
    for (const pg of raw.position_groups) {
      const compName = pg.company?.name || pg.company_name || '';
      const compLogo =
        pg.company?.logo?.source || (typeof pg.company?.logo === 'string' ? pg.company.logo : undefined);
      const compUrl = pg.company?.url || undefined;
      if (Array.isArray(pg.profile_positions) && pg.profile_positions.length > 0) {
        for (const pos of pg.profile_positions) {
          experiences.push({
            title: pos.title || pg.title || 'Role',
            company: pos.company || compName || 'Company',
            companyLogo: compLogo,
            companyUrl: compUrl,
            startDate: fmtYearMonth(pos.date?.start || pg.date?.start),
            endDate: fmtYearMonth(pos.date?.end || pg.date?.end) || (pos.date?.end === null ? 'Present' : undefined),
            location: pos.location || undefined,
            description: pos.description || undefined,
            isCurrent: pos.date?.end === null
          });
        }
      }
    }
  }

  // Educations: LeadOcean resume_data.educations or profile_data
  const rawEdus: any[] = Array.isArray(resume.educations)
    ? resume.educations
    : Array.isArray(prof.profile_educations)
    ? prof.profile_educations
    : Array.isArray(prof.educations)
    ? prof.educations
    : Array.isArray(raw.educations)
    ? raw.educations
    : [];
  const educations: ParsedDossierEducation[] = rawEdus
    .map((edu: any) => ({
      schoolName:
        edu.educational_establishment || edu.school_name || edu.school?.name || edu.school || 'Institution',
      degreeName: edu.diploma || edu.degree_name || edu.degree || undefined,
      fieldOfStudy: edu.specialization || edu.field_of_study || edu.fieldOfStudy || undefined,
      startDate: fmtYearMonth(edu.start_date || edu.date?.start),
      endDate: fmtYearMonth(edu.end_date || edu.date?.end),
      logo:
        edu.school_logo_url ||
        edu.logo ||
        edu.school?.logo?.source ||
        (typeof edu.school?.logo === 'string' ? edu.school.logo : undefined) ||
        undefined,
      schoolUrl: edu.school_url || edu.school?.url || edu.schoolUrl || undefined,
      grade: edu.grade || undefined,
      description: edu.description || undefined
    }))
    .filter((e) => Boolean(e.schoolName));

  // Skills: deduplicate resume_data.r_skills + profile_data.profile_expertises + profile_data.skills
  const skillMap = new Map<string, string>();
  const rSkills = Array.isArray(resume.r_skills)
    ? resume.r_skills.map((s: any) => (typeof s === 'string' ? s : s?.skill_name || s?.name || ''))
    : [];
  const expertises = Array.isArray(prof.profile_expertises) ? prof.profile_expertises : [];
  const legacySkills = Array.isArray(prof.skills)
    ? prof.skills
    : Array.isArray(raw.skills)
    ? raw.skills.map((s: any) => (typeof s === 'string' ? s : s?.name || s?.skill || ''))
    : [];
  for (const s of [...rSkills, ...expertises, ...legacySkills]) {
    const val = typeof s === 'string' ? s.trim() : '';
    if (!val) continue;
    const key = val.toLowerCase();
    if (!skillMap.has(key)) skillMap.set(key, val);
  }

  // Certifications
  const rawCerts: any[] = Array.isArray(resume.certifications)
    ? resume.certifications
    : Array.isArray(prof.profile_certifications)
    ? prof.profile_certifications
    : Array.isArray(raw.certifications)
    ? raw.certifications
    : [];
  const certifications: ParsedDossierCertification[] = rawCerts
    .map((c: any) => ({
      name: c?.name || '',
      authority: c?.authority || c?.company?.name || undefined,
      date: fmtYearMonth(typeof c?.date === 'string' ? c.date : c?.date?.start),
      url: c?.url || undefined,
      logo: c?.logo || c?.company?.logo || undefined,
      licenseNumber: c?.license_number || undefined
    }))
    .filter((c) => Boolean(c.name));

  // Awards
  const rawAwards: any[] = Array.isArray(resume.awards)
    ? resume.awards
    : Array.isArray(prof.profile_awards)
    ? prof.profile_awards
    : Array.isArray(raw.awards)
    ? raw.awards
    : [];
  const awards: ParsedDossierAward[] = rawAwards
    .map((a: any) => ({
      title: a?.title || a?.name || '',
      issuer: a?.issuer || a?.issue || a?.issuer_name || undefined,
      date: fmtYearMonth(a?.date),
      description: a?.description || undefined
    }))
    .filter((a) => Boolean(a.title));

  // Projects
  const rawProjects: any[] = Array.isArray(resume.projects)
    ? resume.projects
    : Array.isArray(prof.profile_projects)
    ? prof.profile_projects
    : Array.isArray(raw.projects)
    ? raw.projects
    : [];
  const projects: ParsedDossierProject[] = rawProjects
    .map((p: any) => ({
      title: p?.title || p?.name || '',
      description: p?.description || undefined,
      startDate: fmtYearMonth(p?.start_date || p?.date?.start),
      endDate: fmtYearMonth(p?.end_date || p?.date?.end),
      url: p?.url || undefined,
      contributorsCount: parseNumberOrUndefined(p?.contributors_count)
    }))
    .filter((p) => Boolean(p.title));

  // Publications
  const rawPublications: any[] = Array.isArray(resume.publications)
    ? resume.publications
    : Array.isArray(prof.profile_publications)
    ? prof.profile_publications
    : Array.isArray(raw.publications)
    ? raw.publications
    : [];
  const publications: ParsedDossierPublication[] = rawPublications
    .map((pub: any) => ({
      name: pub?.name || pub?.title || '',
      publisher: pub?.publisher || undefined,
      date: fmtYearMonth(pub?.date),
      url: pub?.url || undefined,
      authors: Array.isArray(pub?.authors)
        ? pub.authors.map((a: any) => (typeof a === 'string' ? a : a?.name || '')).filter(Boolean)
        : undefined
    }))
    .filter((p) => Boolean(p.name));

  // Courses
  const rawCourses: any[] = Array.isArray(resume.courses)
    ? resume.courses
    : Array.isArray(prof.profile_courses)
    ? prof.profile_courses
    : Array.isArray(raw.courses)
    ? raw.courses
    : [];
  const courses: ParsedDossierCourse[] = rawCourses
    .map((c: any) => ({
      name: c?.name || c?.title || '',
      number: c?.number || undefined
    }))
    .filter((c) => Boolean(c.name));

  // Volunteer Experiences
  const rawVol: any[] = Array.isArray(resume.volunteer_experiences)
    ? resume.volunteer_experiences
    : Array.isArray(prof.profile_volunteer_experiences)
    ? prof.profile_volunteer_experiences
    : Array.isArray(raw.volunteer_experiences)
    ? raw.volunteer_experiences
    : Array.isArray(raw.volunteerExperiences)
    ? raw.volunteerExperiences
    : [];
  const volunteerExperiences: ParsedDossierVolunteerExperience[] = rawVol
    .map((v: any) => ({
      role: v?.role || v?.title || 'Volunteer',
      company: v?.company?.name || v?.company_name || v?.company || v?.organization || 'Organization',
      cause: v?.cause || undefined,
      startDate: fmtYearMonth(v?.start_date || v?.date?.start),
      endDate: fmtYearMonth(v?.end_date || v?.date?.end),
      description: v?.description || undefined
    }))
    .filter((v) => Boolean(v.role || v.company));

  // Organizations
  const rawOrgs: any[] = Array.isArray(resume.organizations)
    ? resume.organizations
    : Array.isArray(prof.profile_organizations)
    ? prof.profile_organizations
    : Array.isArray(raw.organizations)
    ? raw.organizations
    : [];
  const organizations: ParsedDossierOrganization[] = rawOrgs
    .map((o: any) => ({
      name: o?.name || o?.organization || '',
      position: o?.position || o?.role || undefined,
      startDate: fmtYearMonth(o?.start_date || o?.date?.start),
      endDate: fmtYearMonth(o?.end_date || o?.date?.end)
    }))
    .filter((o) => Boolean(o.name));

  // Patents
  const rawPatents: any[] = Array.isArray(resume.patents)
    ? resume.patents
    : Array.isArray(prof.profile_patents)
    ? prof.profile_patents
    : Array.isArray(raw.patents)
    ? raw.patents
    : [];
  const patents: ParsedDossierPatent[] = rawPatents
    .map((p: any) => ({
      title: p?.title || p?.name || '',
      issuer: p?.issuer || undefined,
      number: p?.number || p?.patent_number || undefined,
      date: fmtYearMonth(p?.date),
      url: p?.url || undefined,
      description: p?.description || undefined
    }))
    .filter((p) => Boolean(p.title));

  // Languages (both flat string[] and detailed with proficiency)
  const rawLangs: any[] = Array.isArray(prof.profile_languages)
    ? prof.profile_languages
    : Array.isArray(resume.languages)
    ? resume.languages
    : Array.isArray(raw.languages)
    ? raw.languages
    : [];
  const languagesDetailed: ParsedDossierLanguage[] = rawLangs
    .map((l: any) => ({
      name: typeof l === 'string' ? l : l?.name || l?.language || '',
      proficiency: typeof l === 'object' ? l?.proficiency || l?.level : undefined
    }))
    .filter((l) => Boolean(l.name));
  const languages = languagesDetailed.map((l) => l.name);

  // Tenure dates
  const expStartDates = experiences
    .map((e) => e.startDate)
    .filter((d): d is string => Boolean(d))
    .sort();
  const currentExpStart =
    fmtYearMonth(primaryCur.start_date) || experiences.find((e) => e.isCurrent)?.startDate;

  const careerStartDate =
    fmtYearMonth(raw.statistics?.experience?.tenure?.start || prof.career_start_date || resume.career_start_date) ||
    expStartDates[0];
  const roleTenureStartDate =
    fmtYearMonth(raw.statistics?.experience?.tenure?.title || prof.role_tenure_start_date) || currentExpStart;
  const companyTenureStartDate =
    fmtYearMonth(raw.statistics?.experience?.tenure?.company || prof.company_tenure_start_date) || currentExpStart;

  // Company Intel (LeadOcean + company raw_data + AI Ark company schema)
  const compRaw = raw.company || (person as any).company_raw_data || {};
  const compSummary = compRaw.summary || {};
  const compLink = compRaw.link || {};
  const compFin = compRaw.financial || {};
  const compLoc = compRaw.location || {};
  const compAnalytics = compRaw.analytics || {};

  const growthRaw = compAnalytics?.linkedin?.growth?.all || compRaw.headcount_growth;
  const headcountGrowth = growthRaw
    ? {
        oneMonth: parseNumberOrUndefined(growthRaw.one ?? growthRaw.oneMonth),
        threeMonths: parseNumberOrUndefined(growthRaw.three ?? growthRaw.threeMonths),
        sixMonths: parseNumberOrUndefined(growthRaw.six ?? growthRaw.sixMonths),
        oneYear: parseNumberOrUndefined(growthRaw.twelve ?? growthRaw.oneYear),
        twoYears: parseNumberOrUndefined(growthRaw.twenty_four ?? growthRaw.twoYears)
      }
    : undefined;

  const rawTech = compRaw.technologies || compRaw.tech_stack || primaryCur.company_technologies;
  const techStack = Array.isArray(rawTech)
    ? rawTech
        .map((t: any) => ({
          name: typeof t === 'string' ? t : t?.name || '',
          category: typeof t === 'object' ? t?.category : undefined
        }))
        .filter((t: { name: string }) => Boolean(t.name))
    : undefined;

  const rawAcq = compFin?.acquisition?.contents || compRaw.acquisitions;
  const acquisitions = Array.isArray(rawAcq)
    ? rawAcq.map((acq: any) => ({
        name: acq?.identifier?.name || acq?.name || 'Acquisition',
        price: parseNumberOrUndefined(acq?.price),
        announcedAt: acq?.announced_at || acq?.announcedAt || undefined,
        role: acq?.role || undefined
      }))
    : undefined;

  const globalLocations: string[] = [];
  const rawLocs = compLoc?.locations || compRaw.global_locations;
  if (Array.isArray(rawLocs)) {
    for (const l of rawLocs) {
      const locStr = typeof l === 'string' ? l : l?.short || l?.default || l?.city || l?.country || '';
      if (locStr && !globalLocations.includes(locStr)) {
        globalLocations.push(locStr);
      }
    }
  }

  const domain =
    person.company_domain ||
    primaryCur.company_domain ||
    compLink.domain ||
    contextJob?.company_domain;

  const revenue = formatRevenueString(
    compFin?.revenue?.annual?.amount ??
      compRaw?.revenue?.annual?.amount ??
      compFin?.revenue?.annual?.start ??
      compRaw?.revenue ??
      primaryCur.company_revenue
  );

  const bannerUrl =
    prof.profile_background?.url ||
    prof.background_url ||
    legacyProfile.background?.source ||
    (typeof legacyProfile.background === 'string' ? legacyProfile.background : undefined) ||
    person.banner_url ||
    undefined;

  const avatarUrl =
    prof.profile_picture?.url ||
    legacyProfile.picture?.source ||
    (typeof legacyProfile.picture === 'string' ? legacyProfile.picture : undefined) ||
    raw.picture?.source ||
    (typeof raw.picture === 'string' ? raw.picture : undefined) ||
    undefined;

  const rawHeadline = typeof prof.profile_headline === 'string' ? prof.profile_headline.trim() : '';
  const resolvedCompanyName =
    person.company_name || primaryCur.company_name || compSummary.name || compRaw.name || contextJob?.company_name;
  const headline = isHeadlineMeaningfullyDifferent(rawHeadline, person.title || primaryCur.job_title, resolvedCompanyName)
    ? rawHeadline
    : undefined;

  const rawJobFunc =
    typeof primaryCur.job_functions?.[0]?.level1?.name === 'string'
      ? primaryCur.job_functions[0].level1.name.trim()
      : '';
  const industryVal = (
    person.company_industry ||
    primaryCur.company_industry ||
    compSummary.industry ||
    compRaw.industry ||
    ''
  )
    .toLowerCase()
    .trim();
  const department =
    rawJobFunc ||
    (person.department && person.department.toLowerCase().trim() !== industryVal
      ? person.department
      : undefined) ||
    'General';

  return {
    headline,
    department,
    summary: prof.profile_summary || prof.summary || legacyProfile.summary || undefined,
    avatarUrl,
    bannerUrl,
    connectionsCount:
      prof.profile_metrics?.connections_count ??
      raw.statistics?.network?.connections_count ??
      person.connections_count ??
      undefined,
    followersCount:
      prof.profile_metrics?.followers_count ??
      raw.statistics?.network?.followers_count ??
      person.followers_count ??
      undefined,
    careerStartDate,
    roleTenureStartDate,
    companyTenureStartDate,
    isDecisionMaker: Boolean(prof.profile_is_decision_maker ?? raw.is_decision_maker),
    isVerifiedBadge: Boolean(prof.is_verified || memberBadges.verified),
    isPremium: Boolean(prof.is_premium || memberBadges.premium),
    isHiring: Boolean(prof.is_hiring || memberBadges.hiring || badges.includes('HIRING')),
    isCreator: Boolean(prof.is_creator || memberBadges.creator),
    isOpenToWork: Boolean(
      prof.is_open_to_work ||
        prof.open_to_work ||
        raw.has_member_badges ||
        memberBadges.open_to_work ||
        badges.includes('OPEN_TO_WORK')
    ),
    emails: emailList,
    phones: phoneList,
    experiences,
    educations,
    certifications,
    awards,
    projects,
    publications,
    courses,
    volunteerExperiences,
    organizations,
    patents,
    skills: Array.from(skillMap.values()),
    languages,
    languagesDetailed,
    company: {
      name: person.company_name || primaryCur.company_name || compSummary.name || compRaw.name || contextJob?.company_name,
      domain,
      website:
        compLink.website ||
        (domain ? (domain.startsWith('http') ? domain : `https://${domain}`) : undefined),
      logo:
        person.company_logo ||
        primaryCur.company_logo_url ||
        compSummary.logo?.source ||
        (typeof compSummary.logo === 'string' ? compSummary.logo : undefined),
      industry:
        person.company_industry ||
        primaryCur.company_industry ||
        compSummary.industry ||
        compRaw.industry,
      employeeRange:
        person.company_employee_range ||
        primaryCur.company_employees?.number_of_employees_code ||
        contextJob?.company_employee_range,
      headcount:
        person.company_linkedin_headcount ||
        primaryCur.company_employees?.number_of_employees ||
        compSummary.staff?.total ||
        compRaw.staff?.total ||
        contextJob?.company_linkedin_headcount,
      headquarters:
        person.company_headquarters ||
        compLoc.headquarter?.raw_address ||
        compLoc.headquarter?.default ||
        compLoc.headquarters?.default ||
        primaryCur.company_address,
      description:
        person.company_description ||
        compSummary.description ||
        compSummary.overview ||
        compSummary.tagline,
      linkedinUrl:
        person.company_linkedin_url ||
        primaryCur.company_social_links?.linkedin?.url ||
        compLink.linkedin,
      crunchbaseUrl:
        compLink.crunchbase ||
        compRaw.crunchbase_url ||
        primaryCur.company_social_links?.crunchbase?.url ||
        undefined,
      foundedYear: parseNumberOrUndefined(
        compSummary.founded_year ?? compRaw.founded_year ?? primaryCur.company_founded_year
      ),
      revenue,
      itSpend: parseNumberOrUndefined(
        compFin?.it_spend?.annual?.amount ?? compFin?.aberdeen?.it_spend ?? compRaw.it_spend
      ),
      totalFunding: parseNumberOrUndefined(
        compFin?.funding?.total?.amount ?? compFin?.funding?.total_amount ?? compRaw.total_funding
      ),
      ipoTicker:
        compFin?.ipo?.link?.label || compFin?.ipo?.ticker || compRaw.ipo_ticker || undefined,
      headcountGrowth,
      techStack: techStack && techStack.length > 0 ? techStack : undefined,
      acquisitions: acquisitions && acquisitions.length > 0 ? acquisitions : undefined,
      globalLocations: globalLocations.length > 0 ? globalLocations : undefined
    }
  };
}
