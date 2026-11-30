import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  RefreshCw,
  Search,
  Sparkles,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { HiringTeamMember, MasterJob, Person } from '@shared/types';
import {
  fetchCompanyPeople,
  scanCompanyRoster,
  unlockPersonToPipeline,
  verifyPersonEmail
} from '@/services/dataService';
import { rankHiringTeam } from '@/services/aiService';
import { copyToClipboard } from '@/lib/clipboard';
import { CompanyLogo } from './CompanyLogo';

interface HiringTeamDrawerProps {
  job: MasterJob | null;
  initialTab?: 'hiring_team' | 'all_contacts';
  selectedClientId: string | null;
  onClose: () => void;
  onOpenDossier: (person: Person, job?: MasterJob) => void;
  onOpenOutreach: (jobId: string, personId: string) => void;
  onPipelineUpdated: () => void;
}

type DrawerTab = 'hiring_team' | 'all_contacts';

const SENIORITY_FILTERS = [
  { id: 'all', label: 'All Contacts' },
  { id: 'c_suite', label: 'C-Suite' },
  { id: 'vp', label: 'VP & Exec' },
  { id: 'director', label: 'Director' },
  { id: 'head', label: 'Head of Dept' },
  { id: 'founder', label: 'Founder' },
  { id: 'manager', label: 'Manager' },
  { id: 'senior', label: 'Senior' },
  { id: 'mid_level', label: 'Mid-Level' }
] as const;

function matchesSeniorityFilter(person: Person, filterId: string): boolean {
  if (filterId === 'all') return true;
  const sen = `${person.seniority || ''} ${person.title || ''}`.toLowerCase();
  if (filterId === 'c_suite') {
    return sen.includes('c_suite') || sen.includes('cxo') || /\bchief\b|\bceo\b|\bcto\b|\bcfo\b|\bcoo\b|\bcro\b|\bcpo\b/.test(sen);
  }
  if (filterId === 'vp') {
    return sen.includes('vp') || sen.includes('vice_president') || sen.includes('vice president') || sen.includes('exec');
  }
  if (filterId === 'director') return sen.includes('director');
  if (filterId === 'head') return /\bhead\b/.test(sen);
  if (filterId === 'founder') return sen.includes('founder') || sen.includes('owner') || sen.includes('partner');
  if (filterId === 'manager') return sen.includes('manager');
  if (filterId === 'senior') return sen.includes('senior') || /\bsr\.?\b/.test(sen);
  if (filterId === 'mid_level') return sen.includes('mid') || sen.includes('mid_level') || sen.includes('mid-level');
  return true;
}

function getEnrichmentWeight(p: Person): number {
  let score = 0;
  if (p.work_email) score += 20;
  if (p.raw_data?.experiences?.length || p.raw_data?.full_dossier) score += 10;
  if (p.ai_ark_id) score += 2;
  return score;
}

export const HiringTeamDrawer: React.FC<HiringTeamDrawerProps> = ({
  job,
  initialTab = 'hiring_team',
  selectedClientId,
  onClose,
  onOpenDossier,
  onOpenOutreach,
  onPipelineUpdated
}) => {
  const isCompanyRosterOnly = Boolean(job?.linkedin_job_id?.startsWith('company-'));
  const [activeTab, setActiveTab] = useState<DrawerTab>(isCompanyRosterOnly ? 'all_contacts' : initialTab);
  const [members, setMembers] = useState<HiringTeamMember[]>([]);
  const [roster, setRoster] = useState<Person[]>([]);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);
  const [rescanningRoster, setRescanningRoster] = useState(false);
  const [busyPersonId, setBusyPersonId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState('');
  const [drawerSearch, setDrawerSearch] = useState('');
  const [selectedSeniority, setSelectedSeniority] = useState<string>('all');

  useEffect(() => {
    if (!job) return;
    const companyOnly = Boolean(job.linkedin_job_id?.startsWith('company-'));
    setActiveTab(companyOnly ? 'all_contacts' : initialTab);
    setDrawerSearch('');
    setSelectedSeniority('all');
    setMembers([]);
    setRoster([]);

    let cancelled = false;

    const load = async () => {
      setLoadingRoster(true);
      setStatusNote('Loading company employee roster…');
      try {
        let people = await fetchCompanyPeople(job.company_id);
        if (people.length === 0) {
          setStatusNote('Extracting company roster via LeadOcean (up to 1,000 employees)…');
          await scanCompanyRoster(job.company_id, selectedClientId);
          people = await fetchCompanyPeople(job.company_id);
        }

        if (cancelled) return;
        setRoster(people);
        setLoadingRoster(false);

        if (people.length === 0) {
          setMembers([]);
          setStatusNote('No employees found in LeadOcean for this company.');
          return;
        }

        if (companyOnly) {
          setStatusNote('');
          return;
        }

        setLoadingAi(true);
        setStatusNote('Matching Hiring Manager & Backup Decision-Makers…');
        const ranked = await rankHiringTeam(
          job,
          people,
          job.company_linkedin_headcount,
          job.company_employee_range,
          false
        );
        if (!cancelled) {
          setMembers(ranked.members);
          setStatusNote('');
        }
      } catch (err: any) {
        if (!cancelled) {
          toast.error(err?.message || 'Failed to load company contacts');
          setStatusNote('');
        }
      } finally {
        if (!cancelled) {
          setLoadingRoster(false);
          setLoadingAi(false);
        }
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [job?.id, initialTab]);

  const sortedRoster = useMemo(
    () => [...roster].sort((a, b) => getEnrichmentWeight(b) - getEnrichmentWeight(a)),
    [roster]
  );

  const seniorityCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of SENIORITY_FILTERS) {
      counts[f.id] = f.id === 'all' ? sortedRoster.length : sortedRoster.filter((p) => matchesSeniorityFilter(p, f.id)).length;
    }
    return counts;
  }, [sortedRoster]);

  const filteredRoster = useMemo(() => {
    const q = drawerSearch.trim().toLowerCase();
    return sortedRoster.filter((p) => {
      if (q) {
        const hit =
          (p.full_name || '').toLowerCase().includes(q) ||
          (p.title || '').toLowerCase().includes(q) ||
          (p.location || '').toLowerCase().includes(q);
        if (!hit) return false;
      }
      return matchesSeniorityFilter(p, selectedSeniority);
    });
  }, [sortedRoster, drawerSearch, selectedSeniority]);

  if (!job) return null;

  const updatePersonLocally = (personId: string, patch: Partial<Person>) => {
    setRoster((prev) => prev.map((p) => (p.id === personId ? { ...p, ...patch } : p)));
    setMembers((prev) =>
      prev.map((m) => (m.person.id === personId ? { ...m, person: { ...m.person, ...patch } } : m))
    );
  };

  const handleFindEmail = async (person: Person) => {
    setBusyPersonId(person.id);
    try {
      const res = await verifyPersonEmail(person.id, selectedClientId, {
        allowSafeCatchAll: true,
        unlockToPipeline: Boolean(selectedClientId)
      });
      if (res.verifiedEmail) {
        updatePersonLocally(person.id, {
          work_email: res.verifiedEmail,
          email_status: res.emailStatus
        });
        toast.success(`Verified: ${res.verifiedEmail}`);
        onPipelineUpdated();
      } else {
        updatePersonLocally(person.id, { email_status: res.emailStatus });
        toast.info(`Email status: ${res.emailStatus}`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Verification failed');
    } finally {
      setBusyPersonId(null);
    }
  };

  const handleUnlock = async (person: Person, source: 'hiring_team' | 'directory') => {
    if (!selectedClientId) {
      toast.error('Select a client workspace in the sidebar to add leads to Pipeline.');
      return;
    }
    setBusyPersonId(person.id);
    try {
      await unlockPersonToPipeline(person.id, selectedClientId, 'new_lead', source);
      toast.success(`${person.full_name} added to Pipeline`);
      onPipelineUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to add to pipeline');
    } finally {
      setBusyPersonId(null);
    }
  };

  const handleReanalyzeAi = async () => {
    if (roster.length === 0 || isCompanyRosterOnly) return;
    setLoadingAi(true);
    try {
      const ranked = await rankHiringTeam(
        job,
        roster,
        job.company_linkedin_headcount,
        job.company_employee_range,
        true
      );
      setMembers(ranked.members);
      toast.success(`AI selected ${ranked.members.length} recommended decision-makers`);
    } catch (err: any) {
      toast.error(err?.message || 'AI re-analysis failed');
    } finally {
      setLoadingAi(false);
    }
  };

  const handleRescanRoster = async () => {
    setRescanningRoster(true);
    try {
      const res = await scanCompanyRoster(job.company_id, selectedClientId, true);
      const updated = await fetchCompanyPeople(job.company_id);
      setRoster(updated);
      toast.success(`Roster refreshed: ${updated.length} contacts loaded (LeadOcean total: ${res.totalFound})`);
    } catch (err: any) {
      toast.error(err?.message || 'Roster rescan failed');
    } finally {
      setRescanningRoster(false);
    }
  };

  const renderPersonActions = (person: Person, source: 'hiring_team' | 'directory') => (
    <div className="flex flex-wrap items-center gap-2 pt-1">
      {person.work_email ? (
        <button
          type="button"
          onClick={async () => {
            const ok = await copyToClipboard(person.work_email!);
            if (ok) toast.success('Email copied');
          }}
          className="px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-mono flex items-center gap-1.5 cursor-pointer"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          {person.work_email}
          <Copy className="w-3 h-3" />
        </button>
      ) : (
        <button
          type="button"
          disabled={busyPersonId === person.id}
          onClick={() => handleFindEmail(person)}
          className="px-3 py-1.5 rounded-lg btn-amber-primary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          {busyPersonId === person.id ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Mail className="w-3.5 h-3.5" />
          )}
          Find &amp; Verify Email
        </button>
      )}

      <button
        type="button"
        disabled={busyPersonId === person.id}
        onClick={() => handleUnlock(person, source)}
        className="px-3 py-1.5 rounded-lg btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
      >
        <UserPlus className="w-3.5 h-3.5" />
        Add to Pipeline
      </button>

      <button
        type="button"
        onClick={() => onOpenDossier(person, isCompanyRosterOnly ? undefined : job)}
        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-amber-300 text-xs cursor-pointer"
      >
        Dossier
      </button>

      {!isCompanyRosterOnly && (
        <button
          type="button"
          onClick={() => onOpenOutreach(job.id, person.id)}
          className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-amber-300 text-xs flex items-center gap-1.5 cursor-pointer"
        >
          <Sparkles className="w-3.5 h-3.5 text-amber-600" />
          Pitch
        </button>
      )}
    </div>
  );

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]"
      onClick={onClose}
    >
      <div
        className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-amber-200 flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="p-5 border-b border-amber-100 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <CompanyLogo
              logoUrl={job.company_logo}
              domain={job.company_domain}
              name={job.company_name}
              size="md"
            />
            <div className="min-w-0">
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700 flex items-center gap-1">
                <Users className="w-3.5 h-3.5" />
                {isCompanyRosterOnly ? 'Company Employee Roster' : 'Hiring Team & Company Roster'}
              </div>
              <h2 className="text-base font-bold text-slate-900 truncate">
                {isCompanyRosterOnly ? job.company_name : job.title}
              </h2>
              <div className="text-xs text-slate-500 truncate">
                {job.company_name}
                {job.location && !isCompanyRosterOnly ? ` · ${job.location}` : ''}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Dual-Tab Navigation */}
        <div className="px-5 py-2.5 border-b border-amber-100 bg-amber-50/35 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            {!isCompanyRosterOnly && (
              <button
                type="button"
                onClick={() => setActiveTab('hiring_team')}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                  activeTab === 'hiring_team'
                    ? 'btn-amber-primary'
                    : 'bg-white border border-amber-200 text-slate-700 hover:bg-amber-50'
                }`}
              >
                <Sparkles className="w-3.5 h-3.5" />
                AI Recommended ({members.length})
              </button>
            )}

            <button
              type="button"
              onClick={() => setActiveTab('all_contacts')}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all cursor-pointer ${
                activeTab === 'all_contacts'
                  ? 'btn-amber-primary'
                  : 'bg-white border border-amber-200 text-slate-700 hover:bg-amber-50'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              All Contacts ({roster.length})
            </button>
          </div>

          {activeTab === 'hiring_team' && !isCompanyRosterOnly && roster.length > 0 && (
            <button
              type="button"
              disabled={loadingAi}
              onClick={handleReanalyzeAi}
              className="px-2.5 py-1.5 rounded-lg border border-amber-200 bg-white text-amber-800 hover:bg-amber-50 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              title="Re-run AI decision-maker matching across full roster"
            >
              <RefreshCw className={`w-3 h-3 ${loadingAi ? 'animate-spin' : ''}`} />
              Re-analyze
            </button>
          )}

          {activeTab === 'all_contacts' && (
            <button
              type="button"
              disabled={rescanningRoster}
              onClick={handleRescanRoster}
              className="px-2.5 py-1.5 rounded-lg border border-amber-200 bg-white text-amber-800 hover:bg-amber-50 text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              title="Re-fetch full employee roster from LeadOcean (up to 1,000 employees)"
            >
              <RefreshCw className={`w-3 h-3 ${rescanningRoster ? 'animate-spin' : ''}`} />
              Refresh Roster (1k)
            </button>
          )}
        </div>

        {/* All Contacts Search & Seniority Filters */}
        {activeTab === 'all_contacts' && !loadingRoster && roster.length > 0 && (
          <div className="px-5 py-3 border-b border-slate-100 space-y-2.5 bg-white">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={drawerSearch}
                onChange={(e) => setDrawerSearch(e.target.value)}
                placeholder={`Filter ${roster.length} contacts by name, title, or location…`}
                className="w-full pl-8 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
              />
            </div>

            <div className="flex flex-wrap gap-1.5">
              {SENIORITY_FILTERS.map((f) => {
                const count = seniorityCounts[f.id] ?? 0;
                if (f.id !== 'all' && count === 0) return null;
                const active = selectedSeniority === f.id;
                return (
                  <button
                    key={f.id}
                    type="button"
                    onClick={() => setSelectedSeniority(f.id)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer transition-colors ${
                      active
                        ? 'bg-amber-600 text-white'
                        : 'bg-slate-100 text-slate-700 hover:bg-amber-50'
                    }`}
                  >
                    {f.label} ({count})
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loadingRoster || (activeTab === 'hiring_team' && loadingAi) ? (
            <div className="py-16 flex flex-col items-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin text-amber-600" />
              <span>{statusNote || 'Identifying hiring decision-makers…'}</span>
            </div>
          ) : activeTab === 'hiring_team' && !isCompanyRosterOnly ? (
            members.length === 0 ? (
              <div className="py-16 text-center space-y-3 text-xs text-slate-500">
                <div>{statusNote || 'No AI-recommended hiring decision-makers matched this role.'}</div>
                {roster.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setActiveTab('all_contacts')}
                    className="px-3.5 py-1.5 rounded-lg btn-amber-soft text-xs font-semibold cursor-pointer"
                  >
                    Browse All {roster.length} Contacts
                  </button>
                )}
              </div>
            ) : (
              members.map((m, idx) => (
                <div
                  key={m.person.id}
                  className={`rounded-2xl border p-4 space-y-3 ${
                    idx === 0
                      ? 'bg-amber-50/50 border-amber-300'
                      : 'bg-white border-slate-200 hover:border-amber-200'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                            idx === 0
                              ? 'bg-amber-600 text-white'
                              : 'bg-slate-100 text-slate-700'
                          }`}
                        >
                          {idx === 0 ? 'Rank #1 · Primary Hiring Manager' : `Rank #${idx + 1} · Backup`}
                        </span>
                        {m.confidence && (
                          <span className="text-[10px] font-mono text-slate-500">{m.confidence} Match</span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => onOpenDossier(m.person, job)}
                        className="mt-1.5 text-sm font-bold text-slate-900 hover:text-amber-700 text-left cursor-pointer block"
                      >
                        {m.person.full_name}
                      </button>
                      <div className="text-xs text-slate-600">{m.person.title}</div>
                      {m.person.location && (
                        <div className="text-[11px] text-slate-400 mt-0.5">{m.person.location}</div>
                      )}
                    </div>

                    {m.person.linkedin_url && (
                      <a
                        href={m.person.linkedin_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-amber-700 shrink-0"
                        title="Open LinkedIn Profile"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                      </a>
                    )}
                  </div>

                  {m.whyThisPerson && (
                    <div className="text-[11px] text-slate-600 bg-white/80 rounded-lg px-3 py-2 border border-amber-100">
                      {m.whyThisPerson}
                    </div>
                  )}

                  {renderPersonActions(m.person, 'hiring_team')}
                </div>
              ))
            )
          ) : filteredRoster.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">
              {roster.length === 0
                ? statusNote || 'No employees extracted for this company yet.'
                : 'No contacts match your search/seniority filters.'}
            </div>
          ) : (
            filteredRoster.map((person) => (
              <div
                key={person.id}
                className="rounded-2xl border border-slate-200 hover:border-amber-200 bg-white p-4 space-y-2.5"
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => onOpenDossier(person, isCompanyRosterOnly ? undefined : job)}
                        className="text-sm font-bold text-slate-900 hover:text-amber-700 text-left cursor-pointer"
                      >
                        {person.full_name}
                      </button>
                      {person.seniority && (
                        <span className="px-2 py-0.5 rounded bg-slate-100 text-[10px] font-medium text-slate-600">
                          {person.seniority}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-slate-600">{person.title || 'Title unspecified'}</div>
                    {person.location && (
                      <div className="text-[11px] text-slate-400 mt-0.5">{person.location}</div>
                    )}
                  </div>

                  {person.linkedin_url && (
                    <a
                      href={person.linkedin_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-amber-700 shrink-0"
                      title="Open LinkedIn Profile"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                {renderPersonActions(person, 'directory')}
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
