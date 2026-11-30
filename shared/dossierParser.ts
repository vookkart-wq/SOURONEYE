import type { MasterJob, Person } from './types';

export interface ParsedDossierExperience {
  title: string;
  company: string;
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
  grade?: string;
  description?: string;
}

export interface ParsedDossierCertification {
  name: string;
  authority?: string;
  date?: string;
  licenseNumber?: string;
}

export interface ParsedDossierAward {
  title: string;
  issuer?: string;
  date?: string;
  description?: string;
}

export interface ParsedDossierEmail {
  email: string;
  type?: string;
  status?: string;
}

export interface ParsedDossierPhone {
  phone: string;
  type?: string;
}

export interface ParsedPersonDossier {
  summary?: string;
  avatarUrl?: string;
  connectionsCount?: number;
  isDecisionMaker: boolean;
  emails: ParsedDossierEmail[];
  phones: ParsedDossierPhone[];
  experiences: ParsedDossierExperience[];
  educations: ParsedDossierEducation[];
  certifications: ParsedDossierCertification[];
  awards: ParsedDossierAward[];
  skills: string[];
  languages: string[];
  company: {
    name?: string;
    domain?: string;
    industry?: string;
    employeeRange?: string;
    headcount?: number;
    headquarters?: string;
    description?: string;
    linkedinUrl?: string;
  };
}

function fmtYearMonth(val?: string | null): string | undefined {
  if (!val || typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (!trimmed) return undefined;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed.slice(0, 7);
  return trimmed;
}

export function isRealFullDossier(person?: Person | null): boolean {
  if (!person) return false;
  const raw = person.raw_data;
  if (!raw || typeof raw !== 'object' || Object.keys(raw).length === 0) return false;

  const fullName = person.full_name || raw.profile_data?.profile_full_name || '';
  const lastName = person.last_name || raw.profile_data?.profile_last_name || '';
  if (fullName.includes('*') || lastName.includes('*')) return false;

  const hasLoResumeExperiences = Array.isArray(raw.resume_data?.experiences) && raw.resume_data.experiences.length > 0;
  const hasLoEducations =
    (Array.isArray(raw.resume_data?.educations) && raw.resume_data.educations.length > 0) ||
    (Array.isArray(raw.profile_data?.educations) && raw.profile_data.educations.length > 0);
  const hasLoSkills =
    (Array.isArray(raw.resume_data?.r_skills) && raw.resume_data.r_skills.length > 0) ||
    (Array.isArray(raw.profile_data?.profile_expertises) && raw.profile_data.profile_expertises.length > 0) ||
    (Array.isArray(raw.profile_data?.skills) && raw.profile_data.skills.length > 0);
  const hasLoEnrichedEmails = Array.isArray(raw.contact_data?.contact_emails) && raw.contact_data.contact_emails.length > 0;

  const settledEmail =
    Boolean(person.work_email) ||
    person.email_status === 'verified' ||
    person.email_status === 'not_found' ||
    Boolean(raw.permutation_attempted);

  return (hasLoResumeExperiences || hasLoEducations || hasLoSkills || hasLoEnrichedEmails) && settledEmail;
}

export function parsePersonDossier(person: Person, contextJob?: MasterJob | null): ParsedPersonDossier {
  const raw = person.raw_data || {};
  const prof = raw.profile_data || {};
  const contact = raw.contact_data || {};
  const resume = raw.resume_data || {};

  // Emails
  const emailList: ParsedDossierEmail[] = [];
  const seenEmails = new Set<string>();
  if (person.work_email) {
    seenEmails.add(person.work_email.toLowerCase());
    emailList.push({
      email: person.work_email,
      type: 'work',
      status: person.email_status || 'verified'
    });
  }
  const loEmails: any[] = Array.isArray(contact.contact_emails)
    ? contact.contact_emails
    : Array.isArray(contact.emails)
    ? contact.emails
    : [];
  for (const e of loEmails) {
    const addr = String(e?.email || '').trim();
    if (!addr || seenEmails.has(addr.toLowerCase())) continue;
    seenEmails.add(addr.toLowerCase());
    emailList.push({ email: addr, type: e?.type, status: e?.status });
  }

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

  const currentExps: any[] = Array.isArray(contact.contact_current_experiences) ? contact.contact_current_experiences : [];
  for (const exp of currentExps) {
    const title = exp.job_title || exp.title || '';
    const company = exp.company_name || person.company_name || '';
    if (!title && !company) continue;
    const key = `${title.toLowerCase()}|${company.toLowerCase()}`;
    seenExp.add(key);
    experiences.push({
      title: title || 'Role',
      company: company || 'Company',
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
  for (const exp of resumeExps) {
    const title = exp.job_title || exp.title || '';
    const company = exp.company_name || exp.company || '';
    if (!title && !company) continue;
    const key = `${title.toLowerCase()}|${company.toLowerCase()}`;
    if (seenExp.has(key)) continue;
    seenExp.add(key);
    experiences.push({
      title: title || 'Role',
      company: company || 'Company',
      startDate: fmtYearMonth(exp.start_date),
      endDate: exp.current ? 'Present' : fmtYearMonth(exp.end_date),
      location: exp.company_address || exp.location || undefined,
      seniority: exp.job_seniority?.job_level || undefined,
      description: exp.description || undefined,
      isCurrent: Boolean(exp.current)
    });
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
      schoolName: edu.educational_establishment || edu.school_name || edu.school?.name || edu.school || 'Institution',
      degreeName: edu.diploma || edu.degree_name || edu.degree || undefined,
      fieldOfStudy: edu.specialization || edu.field_of_study || edu.fieldOfStudy || undefined,
      startDate: fmtYearMonth(edu.start_date),
      endDate: fmtYearMonth(edu.end_date),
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
  const legacySkills = Array.isArray(prof.skills) ? prof.skills : [];
  for (const s of [...rSkills, ...expertises, ...legacySkills]) {
    const val = typeof s === 'string' ? s.trim() : '';
    if (!val) continue;
    const key = val.toLowerCase();
    if (!skillMap.has(key)) skillMap.set(key, val);
  }

  // Certifications
  const rawCerts: any[] = Array.isArray(resume.certifications)
    ? resume.certifications
    : Array.isArray(raw.certifications)
    ? raw.certifications
    : [];
  const certifications: ParsedDossierCertification[] = rawCerts
    .map((c: any) => ({
      name: c?.name || '',
      authority: c?.authority || c?.company?.name || undefined,
      date: fmtYearMonth(typeof c?.date === 'string' ? c.date : c?.date?.start),
      licenseNumber: c?.license_number || undefined
    }))
    .filter((c) => Boolean(c.name));

  // Awards
  const rawAwards: any[] = Array.isArray(resume.awards)
    ? resume.awards
    : Array.isArray(raw.awards)
    ? raw.awards
    : [];
  const awards: ParsedDossierAward[] = rawAwards
    .map((a: any) => ({
      title: a?.title || a?.name || '',
      issuer: a?.issuer || undefined,
      date: fmtYearMonth(a?.date),
      description: a?.description || undefined
    }))
    .filter((a) => Boolean(a.title));

  // Languages
  const rawLangs: any[] = Array.isArray(prof.profile_languages)
    ? prof.profile_languages
    : Array.isArray(raw.languages)
    ? raw.languages
    : [];
  const languages = rawLangs
    .map((l: any) => (typeof l === 'string' ? l : l?.name || l?.language || ''))
    .filter(Boolean);

  const primaryCur = currentExps[0] || {};
  return {
    summary: prof.profile_summary || prof.summary || undefined,
    avatarUrl: prof.profile_picture?.url || undefined,
    connectionsCount: prof.profile_metrics?.connections_count ?? undefined,
    isDecisionMaker: Boolean(prof.profile_is_decision_maker),
    emails: emailList,
    phones: phoneList,
    experiences,
    educations,
    certifications,
    awards,
    skills: Array.from(skillMap.values()),
    languages,
    company: {
      name: person.company_name || primaryCur.company_name || contextJob?.company_name,
      domain: person.company_domain || primaryCur.company_domain || contextJob?.company_domain,
      industry: person.company_industry || primaryCur.company_industry,
      employeeRange:
        person.company_employee_range ||
        primaryCur.company_employees?.number_of_employees_code ||
        contextJob?.company_employee_range,
      headcount:
        person.company_linkedin_headcount ||
        primaryCur.company_employees?.number_of_employees ||
        contextJob?.company_linkedin_headcount,
      headquarters: person.company_headquarters,
      description: person.company_description,
      linkedinUrl: person.company_linkedin_url || primaryCur.company_social_links?.linkedin?.url
    }
  };
}
