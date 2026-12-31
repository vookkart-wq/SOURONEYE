import { describe, expect, it } from 'vitest';
import { calculateAccuratePostedDate, formatCompactNumber } from '../shared/dateUtils';
import { cleanCorporateDomain, generateEmailPermutations } from '../shared/emailPermutations';
import {
  classifyEmailCategory,
  isCurrentCompanyEmail,
  normalizeLeadOceanEmailStatus,
  pickBestCurrentLeadOceanEmail
} from '../shared/emailDomain';
import {
  cleanJobDescriptionForAi,
  inferSeniorityFromTitle,
  normalizeLinkedInCompanyUrl,
  parseBatchJobsHtml,
  parseCompanyHtml
} from '../shared/jobHtmlParser';
import {
  getMaxBackupsForCompanySize,
  rankHiringTeamDeterministic
} from '../shared/hiringTeamHeuristics';
import { isHeadlineMeaningfullyDifferent, parsePersonDossier } from '../shared/dossierParser';
import type { Person } from '../shared/types';

describe('dateUtils', () => {
  it('computes accurate timestamps from LinkedIn relative strings', () => {
    const base = Date.UTC(2026, 10, 30, 12, 0, 0);
    const twoHours = calculateAccuratePostedDate(undefined, '2 hours ago', true, base);
    expect(twoHours).toBe(new Date(base - 2 * 3600 * 1000).toISOString());

    const oneDay24h = calculateAccuratePostedDate(undefined, '1 day ago', true, base);
    expect(oneDay24h).toBe(new Date(base - 20 * 3600 * 1000).toISOString());

    const twoWeeks = calculateAccuratePostedDate(undefined, '2 weeks ago', false, base);
    expect(twoWeeks).toBe(new Date(base - 14 * 24 * 3600 * 1000).toISOString());
  });

  it('formats compact counts cleanly', () => {
    expect(formatCompactNumber(950)).toBe('950');
    expect(formatCompactNumber(1500)).toBe('1.5K');
    expect(formatCompactNumber(1238424)).toBe('1.2M');
  });
});

describe('emailPermutations', () => {
  it('generates 15 unique corporate email permutations ordered by priority', () => {
    const perms = generateEmailPermutations('Dr. José-María', "O'Connor", 'https://www.Acme.com/about');
    expect(perms).toHaveLength(15);
    expect(perms[0]).toBe('josemaria@acme.com');
    expect(perms[1]).toBe('josemaria.oconnor@acme.com');
    expect(perms[3]).toBe('joconnor@acme.com');
  });

  it('blocks social and ATS domains when cleaning corporate domains', () => {
    expect(cleanCorporateDomain('https://www.greenhouse.io/acme', true)).toBe('');
    expect(cleanCorporateDomain('https://www.linkedin.com/company/acme', true)).toBe('');
    expect(cleanCorporateDomain('https://www.namespace.so/careers', true)).toBe('namespace.so');
  });
});

describe('emailDomain', () => {
  it('classifies current, old, school, and personal emails accurately', () => {
    const dexmateCtx = {
      companyDomain: 'dexmate.ai',
      companyName: 'Dexmate',
      rawData: {
        contact_data: {
          contact_current_experiences: [{ current: true, company_name: 'Dexmate', company_domain: 'dexmate.ai' }]
        },
        resume_data: {
          educations: [{ educational_establishment: 'Nanyang Technological University Singapore' }]
        }
      }
    };

    expect(classifyEmailCategory('haozhe.xie@dexmate.ai', dexmateCtx)).toBe('current');
    expect(classifyEmailCategory('haozhe.xie@eu.dexmate.ai', dexmateCtx)).toBe('current');
    expect(classifyEmailCategory('haozhe.xie@ntu.edu.sg', dexmateCtx, 'work_other')).toBe('school');
    expect(classifyEmailCategory('haozhe.xie@tencent.com', dexmateCtx, 'work_other')).toBe('old');
    expect(classifyEmailCategory('haozhe@gmail.com', dexmateCtx, 'work')).toBe('personal');
    expect(classifyEmailCategory('haozhe@outlook.co.uk', dexmateCtx)).toBe('personal');
    expect(isCurrentCompanyEmail('haozhe.xie@ntu.edu.sg', dexmateCtx)).toBe(false);
  });

  it('accepts LeadOcean verified current-experience alias domains (arix-tech.com / dromeda.com.au)', () => {
    const arixCtx = {
      companyDomain: 'arixtech.com',
      companyName: 'ARIX Technologies',
      rawData: {
        contact_data: {
          contact_current_experiences: [
            { current: true, company_name: 'ARIX Technologies', company_domain: 'arix-tech.com' }
          ]
        }
      }
    };
    expect(classifyEmailCategory('tyler.flanagan@arix-tech.com', arixCtx)).toBe('current');

    const andromedaCtx = {
      companyDomain: 'andromedarobotics.ai',
      companyName: 'Andromeda',
      rawData: {
        contact_data: {
          contact_current_experiences: [
            { current: true, company_name: 'Andromeda', company_domain: 'dromeda.com.au' }
          ]
        }
      }
    };
    expect(classifyEmailCategory('erika@dromeda.com.au', andromedaCtx)).toBe('current');
  });

  it('prefers current-domain verified emails and never treats derived or mismatched emails as verified', () => {
    expect(normalizeLeadOceanEmailStatus('derived')).toBe('derived');
    expect(normalizeLeadOceanEmailStatus('unknown')).toBe('unverified');
    expect(normalizeLeadOceanEmailStatus('catch_all')).toBe('catch_all');
    expect(normalizeLeadOceanEmailStatus('verified')).toBe('verified');

    const onlySchool = pickBestCurrentLeadOceanEmail(
      {
        contact_emails: [{ email: 'haozhe.xie@ntu.edu.sg', type: 'work_other', status: 'catch_all' }]
      },
      { companyDomain: 'dexmate.ai', companyName: 'Dexmate' }
    );
    expect(onlySchool.currentEmail).toBeNull();
    expect(onlySchool.hasMismatchedOnly).toBe(true);

    const mixed = pickBestCurrentLeadOceanEmail(
      {
        contact_emails: [
          { email: 'old@tencent.com', type: 'work', status: 'verified', priority: 1 },
          { email: 'haozhe@dexmate.ai', type: 'work', status: 'derived', priority: 2 }
        ]
      },
      { companyDomain: 'dexmate.ai', companyName: 'Dexmate' }
    );
    expect(mixed.currentEmail).toBe('haozhe@dexmate.ai');
    expect(mixed.currentStatus).toBe('derived');
    expect(mixed.hasMismatchedOnly).toBe(false);
  });
});

describe('jobHtmlParser', () => {
  it('normalizes LinkedIn company URLs and strips duplicates', () => {
    expect(normalizeLinkedInCompanyUrl('linkedin.com/company/acme/?trk=123')).toBe(
      'https://www.linkedin.com/company/acme'
    );
    expect(
      normalizeLinkedInCompanyUrl('https://linkedin.com/company/firsthttps://linkedin.com/company/second')
    ).toBe('https://www.linkedin.com/company/first');
  });

  it('parses LinkedIn guest batch search cards', () => {
    const html = `
      <ul>
        <li>
          <div data-entity-urn="urn:li:jobPosting:4100293847">
            <a class="base-card__full-link" href="https://www.linkedin.com/jobs/view/4100293847?refId=abc">link</a>
            <h3 class="base-search-card__title">VP of Engineering</h3>
            <h4 class="base-search-card__subtitle"><a href="https://www.linkedin.com/company/10667?trk=1">Acme Corp</a></h4>
            <span class="job-search-card__location">San Francisco, CA</span>
            <time datetime="2026-11-30">3 hours ago</time>
          </div>
        </li>
      </ul>
    `;
    const jobs = parseBatchJobsHtml(html);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      jobId: '4100293847',
      title: 'VP of Engineering',
      companyName: 'Acme Corp',
      companyUrl: 'https://www.linkedin.com/company/10667',
      location: 'San Francisco, CA',
      postedDateRelative: '3 hours ago'
    });
  });

  it('parses company numeric ID and headcount from HTML', () => {
    const html = `
      <html>
        <head><title>Namespace | LinkedIn</title></head>
        <body>
          <div data-semaphore-content-urn="urn:li:organization:76501897"></div>
          <dt>Industry</dt><dd>Software Development</dd>
          <dt>Company size</dt><dd>51-200 employees</dd>
          <span>Discover all 134 employees</span>
        </body>
      </html>
    `;
    const meta = parseCompanyHtml(html, 'https://www.linkedin.com/company/namespace');
    expect(meta.linkedin_company_id).toBe('76501897');
    expect(meta.name).toBe('Namespace');
    expect(meta.industry).toBe('Software Development');
    expect(meta.linkedin_headcount).toBe(134);
    expect(meta.employee_range).toBe('51-200 employees');
  });

  it('infers seniority and strips EEO boilerplate', () => {
    expect(inferSeniorityFromTitle('Staff Software Engineer')).toBe('Mid-Senior level');
    expect(inferSeniorityFromTitle('Director of Product')).toBe('Director');
    expect(inferSeniorityFromTitle('Chief Technology Officer')).toBe('Executive');
    const longDesc = `${'A'.repeat(600)} Equal Opportunity Employer legal text`;
    expect(cleanJobDescriptionForAi(longDesc)).not.toContain('legal text');
  });
});

describe('hiringTeamHeuristics', () => {
  const makePerson = (id: string, full_name: string, title: string, location = 'San Francisco, CA'): Person => ({
    id,
    company_id: 'comp-1',
    full_name,
    title,
    location,
    created_at: '2026-01-01T00:00:00Z'
  });

  it('excludes EAs and Recruiters for engineering roles and ranks VP Engineering #1', () => {
    const roster: Person[] = [
      makePerson('1', 'Recruiter Bob', 'Senior Technical Recruiter'),
      makePerson('2', 'EA Alice', 'Executive Assistant to CEO'),
      makePerson('3', 'Sales Sam', 'VP of Sales'),
      makePerson('4', 'Eng Elena', 'VP of Engineering'),
      makePerson('5', 'CEO Max', 'Chief Executive Officer')
    ];

    const ranked = rankHiringTeamDeterministic(
      { title: 'Senior Backend Engineer', department: 'Engineering & IT', location: 'San Francisco, CA' },
      roster
    );

    expect(ranked.map((m) => m.person.id)).not.toContain('1');
    expect(ranked.map((m) => m.person.id)).not.toContain('2');
    expect(ranked.map((m) => m.person.id)).not.toContain('3');
    expect(ranked[0].person.id).toBe('4');
    expect(ranked[0].contactType).toBe('Hiring Manager');
  });

  it('allows HR leadership when the target role is HR', () => {
    const roster: Person[] = [
      makePerson('1', 'HR VP', 'VP of People & Talent'),
      makePerson('2', 'EA Alice', 'Executive Assistant')
    ];
    const ranked = rankHiringTeamDeterministic(
      { title: 'Head of Talent Acquisition', department: 'Human Resources', location: 'Remote' },
      roster
    );
    expect(ranked.map((m) => m.person.id)).toEqual(['1']);
  });

  it('caps backup count dynamically by company size', () => {
    expect(getMaxBackupsForCompanySize(15, '1-10')).toBe(0);
    expect(getMaxBackupsForCompanySize(40, '11-50')).toBe(1);
    expect(getMaxBackupsForCompanySize(120, '51-200')).toBe(2);
    expect(getMaxBackupsForCompanySize(500, '201-500')).toBe(3);
  });
});

describe('dossierParser headline and department', () => {
  it('shows headline only when it adds meaningful detail beyond title and company', () => {
    expect(
      isHeadlineMeaningfullyDifferent(
        'R&D Leader of Singapore Office at Dexmate',
        'R&D Lead of Singapore Office',
        'Dexmate'
      )
    ).toBe(false);
    expect(
      isHeadlineMeaningfullyDifferent(
        'Mechanical Engineer at PetroBot Technologies',
        'Mechanical Engineer',
        'Petrobot Technologies'
      )
    ).toBe(false);
    expect(
      isHeadlineMeaningfullyDifferent(
        'Infrastructure Engineer | Platform Engineering | Kubernetes',
        'Senior Software Engineer',
        'Humanoid'
      )
    ).toBe(true);
    expect(
      isHeadlineMeaningfullyDifferent(
        'Electrical Engineer - Tethys Robotics | ETH Startup',
        'Electrical Engineer',
        'Tethys Robotics'
      )
    ).toBe(true);
  });

  it('uses job_functions for department instead of company_industry', () => {
    const person: Person = {
      id: 'p1',
      company_id: 'c1',
      full_name: 'Haozhe Xie',
      title: 'R&D Lead of Singapore Office',
      department: 'Robotics Engineering',
      company_industry: 'Robotics Engineering',
      raw_data: {
        profile_data: {
          profile_headline: 'R&D Leader of Singapore Office at Dexmate'
        },
        contact_data: {
          contact_current_experiences: [
            {
              current: true,
              company_name: 'Dexmate',
              company_industry: 'Robotics Engineering',
              job_title: 'R&D Lead of Singapore Office',
              job_functions: [{ level1: { name: 'Other' } }]
            }
          ]
        }
      },
      created_at: '2026-01-01T00:00:00Z'
    };
    const parsed = parsePersonDossier(person);
    expect(parsed.headline).toBeUndefined();
    expect(parsed.department).toBe('Other');
  });
});
