import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  Copy,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  UserCheck,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { HiringTeamMember, MasterJob, Person } from '@shared/types';
import { isRealFullDossier } from '@shared/dossierParser';
import {
  enrichSinglePerson,
  fetchCompanyPeople,
  fetchUnlockedPersonIdsForCompany,
  scanCompanyRoster
} from '@/services/dataService';
import {
  getCustomSourcingPrompt,
  isCustomSourcingPromptActive,
  rankHiringTeam
} from '@/services/aiService';
import { getCachedSessionUser } from '@/services/authService';
import { copyToClipboard } from '@/lib/clipboard';
import { CompanyLogo } from './CompanyLogo';

interface HiringTeamDrawerProps {
  job: MasterJob | null;
  initialTab?: 'hiring_team' | 'all_contacts';
  selectedClientId: string | null;
  viewMode?: 'admin' | 'client';
  lastEnrichedPerson?: Person | null;
  onClose: () => void;
  onOpenDossier: (person: Person, job?: MasterJob) => void;
  onJobUpdated?: (job: MasterJob) => void;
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
    return (
      sen.includes('c_suite') ||
      sen.includes('cxo') ||
      /\bchief\b|\bceo\b|\bcto\b|\bcfo\b|\bcoo\b|\bcro\b|\bcpo\b/.test(sen)
    );
  }
  if (filterId === 'vp') {
    return (
      sen.includes('vp') ||
      sen.includes('vice_president') ||
      sen.includes('vice president') ||
      sen.includes('exec')
    );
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
  if (
    isRealFullDossier(p) ||
    p.raw_data?.resume_data?.experiences?.length ||
    p.raw_data?.resume_data?.educations?.length ||
    p.raw_data?.contact_data?.contact_current_experiences?.length ||
    p.raw_data?.experiences?.length ||
    p.raw_data?.educations?.length
  ) {
    score += 10;
  }
  if (p.phone) score += 5;
  if (p.leadocean_id || p.ai_ark_id) score += 2;
  return score;
}

export const HiringTeamDrawer: React.FC<HiringTeamDrawerProps> = ({
  job,
  initialTab = 'hiring_team',
  selectedClientId,
  viewMode,
  lastEnrichedPerson,
  onClose,
  onOpenDossier,
  onJobUpdated
}) => {
  const isCompanyRosterOnly =
    initialTab === 'all_contacts' || Boolean(job?.linkedin_job_id?.startsWith('company-'));
  const [activeTab, setActiveTab] = useState<DrawerTab>(isCompanyRosterOnly ? 'all_contacts' : initialTab);
  const [members, setMembers] = useState<HiringTeamMember[]>([]);
  const [roster, setRoster] = useState<Person[]>([]);
  const [loadingRoster, setLoadingRoster] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);
  const [modelUsed, setModelUsed] = useState<string>('gpt-6-luna');
  const [usedAi, setUsedAi] = useState<boolean>(false);
  const [rescanningRoster, setRescanningRoster] = useState(false);
  const [unlockingIds, setUnlockingIds] = useState<Set<string>>(new Set());
  const [copiedEmail, setCopiedEmail] = useState<string | null>(null);
  const [expandedReasonIds, setExpandedReasonIds] = useState<Set<string>>(new Set());
  const [drawerSearch, setDrawerSearch] = useState('');
  const [selectedSeniority, setSelectedSeniority] = useState<string>('all');

  const effectiveClientMasked = useMemo(() => {
    if (!selectedClientId) return false;
    if (viewMode === 'client') return true;
    if (viewMode === 'admin') return false;
    const user = getCachedSessionUser();
    return Boolean(user && user.role !== 'super_admin');
  }, [selectedClientId, viewMode]);

  const applyClientMasking = async (peopleList: Person[]): Promise<Person[]> => {
    if (!effectiveClientMasked || !selectedClientId || peopleList.length === 0) {
      return peopleList;
    }
    const unlockedSet = await fetchUnlockedPersonIdsForCompany(
      selectedClientId,
      peopleList.map((p) => p.id)
    );
    return peopleList.map((p) => {
      if (unlockedSet.has(p.id)) return p;
      return {
        ...p,
        work_email: undefined,
        email_status: 'unverified'
      };
    });
  };

  // Sync live updates from PersonDossierDrawer auto-enrichment back into cards immediately
  useEffect(() => {
    if (!lastEnrichedPerson) return;
    setRoster((prev) => prev.map((p) => (p.id === lastEnrichedPerson.id ? { ...p, ...lastEnrichedPerson } : p)));
    setMembers((prev) =>
      prev.map((m) =>
        m.person.id === lastEnrichedPerson.id ? { ...m, person: { ...m.person, ...lastEnrichedPerson } } : m
      )
    );
  }, [lastEnrichedPerson]);

  useEffect(() => {
    if (!job) return;
    const companyOnly = Boolean(job.linkedin_job_id?.startsWith('company-'));
    const startTab: DrawerTab = companyOnly ? 'all_contacts' : initialTab;
    setActiveTab(startTab);
    setDrawerSearch('');
    setSelectedSeniority('all');
    setExpandedReasonIds(new Set());
    setMembers([]);
    setRoster([]);
    setUsedAi(false);

    let cancelled = false;

    const load = async () => {
      setLoadingRoster(true);
      try {
        let people = await fetchCompanyPeople(job.company_id);
        if (people.length === 0) {
          await scanCompanyRoster(job.company_id, selectedClientId);
          people = await fetchCompanyPeople(job.company_id);
        }

        const maskedPeople = await applyClientMasking(people);
        if (cancelled) return;
        setRoster(maskedPeople);
        setLoadingRoster(false);

        if (maskedPeople.length === 0 || companyOnly) return;

        setLoadingAi(true);
        const customPrompt = isCustomSourcingPromptActive(selectedClientId)
          ? getCustomSourcingPrompt(selectedClientId)
          : undefined;
        const ranked = await rankHiringTeam(
          job,
          maskedPeople,
          job.company_linkedin_headcount,
          job.company_employee_range,
          false,
          { customPrompt, clientId: selectedClientId }
        );
        if (!cancelled) {
          setMembers(ranked.members);
          setUsedAi(ranked.usedAi);
          if (ranked.modelUsed) setModelUsed(ranked.modelUsed);
          if (ranked.savedTargetContacts) {
            onJobUpdated?.({ ...job, ai_target_contacts: ranked.savedTargetContacts });
          }
          if (!ranked.usedAi && ranked.aiError) {
            toast.warning(`AI analysis fallback: ${ranked.aiError}`);
          }
        }
      } catch (err: any) {
        if (!cancelled) {
          toast.error(err?.message || 'Failed to load company contacts');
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
  }, [job?.id, initialTab, selectedClientId, viewMode]);

  useEffect(() => {
    if (!job) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[data-testid="person-dossier-drawer"]')) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [job, onClose]);

  const sortedRoster = useMemo(
    () => [...roster].sort((a, b) => getEnrichmentWeight(b) - getEnrichmentWeight(a)),
    [roster]
  );

  const seniorityCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const f of SENIORITY_FILTERS) {
      counts[f.id] =
        f.id === 'all'
          ? sortedRoster.length
          : sortedRoster.filter((p) => matchesSeniorityFilter(p, f.id)).length;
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

  const toggleReasonExpanded = (id: string) => {
    setExpandedReasonIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleCopyEmail = async (email: string) => {
    const ok = await copyToClipboard(email);
    if (ok) {
      setCopiedEmail(email);
      toast.success('Email copied to clipboard');
      setTimeout(() => setCopiedEmail(null), 2000);
    }
  };

  const handleUnlockInline = async (person: Person) => {
    setUnlockingIds((prev) => new Set(prev).add(person.id));
    try {
      const res = await enrichSinglePerson(person.id, selectedClientId, false);
      if (res.person) {
        const updated: Person = { ...person, ...res.person };
        setRoster((prev) => prev.map((p) => (p.id === person.id ? updated : p)));
        setMembers((prev) =>
          prev.map((m) => (m.person.id === person.id ? { ...m, person: updated } : m))
        );
        if (updated.work_email) {
          toast.success(`Unlocked ${updated.work_email}${res.cached ? ' (cached)' : ''}`);
        } else {
          toast.success(`Profile enriched${res.cached ? ' (cached)' : ''}`);
        }
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to unlock contact');
    } finally {
      setUnlockingIds((prev) => {
        const next = new Set(prev);
        next.delete(person.id);
        return next;
      });
    }
  };

  const handleReanalyzeAi = async () => {
    if (roster.length === 0 || Boolean(job.linkedin_job_id?.startsWith('company-'))) return;
    setLoadingAi(true);
    try {
      const customPrompt = isCustomSourcingPromptActive(selectedClientId)
        ? getCustomSourcingPrompt(selectedClientId)
        : undefined;
      const ranked = await rankHiringTeam(
        job,
        roster,
        job.company_linkedin_headcount,
        job.company_employee_range,
        true,
        { customPrompt, clientId: selectedClientId }
      );
      setMembers(ranked.members);
      setUsedAi(ranked.usedAi);
      if (ranked.modelUsed) setModelUsed(ranked.modelUsed);
      if (ranked.savedTargetContacts) {
        onJobUpdated?.({ ...job, ai_target_contacts: ranked.savedTargetContacts });
      }
      if (ranked.usedAi) {
        toast.success(`AI identified ${ranked.members.length} relevant decision-makers`);
      } else {
        toast.warning(ranked.aiError || 'AI fallback used');
      }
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
      const masked = await applyClientMasking(updated);
      setRoster(masked);
      toast.success(
        `Roster refreshed: ${masked.length} contacts loaded (LeadOcean total: ${res.totalFound})`
      );
    } catch (err: any) {
      toast.error(err?.message || 'Roster rescan failed');
    } finally {
      setRescanningRoster(false);
    }
  };

  const isPureCompanyView = Boolean(job.linkedin_job_id?.startsWith('company-'));

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 overflow-hidden bg-slate-900/30 backdrop-blur-xs cursor-pointer"
    >
      <div className="absolute inset-y-0 right-0 max-w-full flex pl-10 pointer-events-none">
        <div
          onClick={(e) => e.stopPropagation()}
          className="w-screen max-w-xl bg-white shadow-2xl border-l border-amber-200/80 flex flex-col pointer-events-auto cursor-default font-sans"
        >
          {/* Header */}
          <div className="px-6 py-4 border-b border-amber-100/80 flex items-center justify-between gap-4 bg-slate-50/50">
            <div className="flex items-center gap-3 min-w-0">
              <CompanyLogo
                logoUrl={job.company_logo}
                domain={job.company_domain}
                name={job.company_name}
                size="md"
              />
              <div className="space-y-0.5 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <h2 className="text-base font-bold text-slate-900 truncate" title={job.company_name}>
                    {job.company_name}
                  </h2>
                  {!isPureCompanyView && usedAi && !effectiveClientMasked && (
                    <span className="px-1.5 py-0.5 rounded-md text-[10px] font-mono font-bold bg-amber-100 text-amber-900 border border-amber-200 shrink-0">
                      {modelUsed || 'gpt-6-luna'}
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
                  <span
                    className="font-medium text-slate-700 truncate"
                    title={isPureCompanyView ? 'Company Directory' : job.title}
                  >
                    {isPureCompanyView ? `Company Directory (${roster.length} contacts)` : job.title}
                  </span>
                  {!isPureCompanyView && job.location && (
                    <>
                      <span className="text-slate-300 shrink-0">•</span>
                      <span className="truncate shrink-0 text-slate-500" title={job.location}>
                        {job.location}
                      </span>
                    </>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="text-slate-400 hover:text-slate-600 p-1.5 rounded-lg hover:bg-slate-200/50 transition-colors cursor-pointer shrink-0"
              title="Close drawer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Underline Tab Bar */}
          <div className="px-6 border-b border-amber-100/80 flex items-center justify-between text-xs font-medium bg-white">
            <div className="flex gap-6">
              {!isPureCompanyView && (
                <div className="flex items-center">
                  <button
                    type="button"
                    onClick={() => setActiveTab('hiring_team')}
                    className={`py-3 border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer ${
                      activeTab === 'hiring_team'
                        ? 'border-amber-600 text-amber-600 font-semibold'
                        : 'border-transparent text-slate-500 hover:text-slate-800'
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    <span>
                      AI Recommended{' '}
                      {members.length > 0 ? `(${members.length})` : loadingAi ? '(Analyzing...)' : ''}
                    </span>
                  </button>
                  {roster.length > 0 && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleReanalyzeAi();
                      }}
                      disabled={loadingAi}
                      className="ml-1 p-1 rounded-md text-slate-400 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer"
                      title="Re-analyze decision makers for this job"
                    >
                      <RefreshCw className={`w-3 h-3 ${loadingAi ? 'animate-spin text-amber-600' : ''}`} />
                    </button>
                  )}
                </div>
              )}

              <div className="flex items-center">
                <button
                  type="button"
                  onClick={() => setActiveTab('all_contacts')}
                  className={`py-3 border-b-2 transition-colors flex items-center gap-1.5 cursor-pointer ${
                    activeTab === 'all_contacts'
                      ? 'border-amber-600 text-amber-600 font-semibold'
                      : 'border-transparent text-slate-500 hover:text-slate-800'
                  }`}
                >
                  <Users className="w-3.5 h-3.5" />
                  <span>All Contacts ({roster.length})</span>
                </button>
                {activeTab === 'all_contacts' && (
                  <button
                    type="button"
                    disabled={rescanningRoster}
                    onClick={handleRescanRoster}
                    className="ml-1 p-1 rounded-md text-slate-400 hover:text-amber-700 hover:bg-amber-50 transition-colors cursor-pointer"
                    title="Refresh full employee roster (up to 1,000)"
                  >
                    <RefreshCw className={`w-3 h-3 ${rescanningRoster ? 'animate-spin text-amber-600' : ''}`} />
                  </button>
                )}
              </div>
            </div>

            <span className="text-[11px] text-slate-400 font-mono truncate max-w-[140px]">
              {job.company_domain || ''}
            </span>
          </div>

          {/* Search & Seniority Filter Pills on All Contacts */}
          {activeTab === 'all_contacts' && roster.length > 0 && (
            <div className="px-6 py-3 bg-slate-50/70 border-b border-amber-100/80 space-y-2.5">
              <div className="relative w-full">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={drawerSearch}
                  onChange={(e) => setDrawerSearch(e.target.value)}
                  placeholder="Search among all contacts by name, title, or location..."
                  className="w-full bg-white border border-amber-200/80 rounded-xl pl-8 pr-8 py-1.5 text-xs text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#D97706]/20 focus:border-[#D97706] transition-all"
                />
                {drawerSearch && (
                  <button
                    type="button"
                    onClick={() => setDrawerSearch('')}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-amber-700 hover:bg-amber-100/50 rounded-full transition-colors cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                {SENIORITY_FILTERS.map((sen) => {
                  const count = seniorityCounts[sen.id] ?? 0;
                  const isActive = selectedSeniority === sen.id;
                  if (sen.id !== 'all' && count === 0) return null;
                  return (
                    <button
                      key={sen.id}
                      type="button"
                      onClick={() => setSelectedSeniority(sen.id)}
                      className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                        isActive
                          ? 'bg-[#D97706] text-white shadow-xs'
                          : 'bg-white text-[#64748B] hover:text-[#1E293B] hover:bg-slate-100 border border-amber-200/80'
                      }`}
                    >
                      <span>{sen.label}</span>
                      <span className={`ml-1 text-[10px] font-mono ${isActive ? 'text-amber-100' : 'text-slate-400'}`}>
                        ({count})
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Body Content */}
          <div className="flex-1 overflow-y-auto p-6 space-y-4 bg-slate-50/30">
            {loadingRoster ? (
              <div className="flex flex-col items-center justify-center py-20 text-slate-400 gap-3">
                <RefreshCw className="w-6 h-6 animate-spin text-amber-600" />
                <p className="text-xs">Loading company contacts…</p>
              </div>
            ) : roster.length === 0 ? (
              <div className="bg-white rounded-2xl border border-amber-200/80 p-8 text-center space-y-3 shadow-sm my-6">
                <div className="w-12 h-12 rounded-2xl bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                  <Users className="w-6 h-6" />
                </div>
                <div className="space-y-1 max-w-sm mx-auto">
                  <h3 className="font-semibold text-slate-900 text-sm">No Contacts on File</h3>
                  <p className="text-xs text-slate-500">
                    Click refresh to extract leadership &amp; employee contacts from LeadOcean.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleRescanRoster}
                  disabled={rescanningRoster}
                  className="px-5 py-2.5 bg-amber-600 hover:bg-amber-700 text-white text-xs font-medium rounded-xl shadow-sm inline-flex items-center gap-2 mx-auto disabled:opacity-50 cursor-pointer"
                >
                  <Sparkles className={`w-3.5 h-3.5 ${rescanningRoster ? 'animate-spin' : ''}`} />
                  <span>{rescanningRoster ? 'Extracting Roster...' : 'Scan Company Roster'}</span>
                </button>
              </div>
            ) : activeTab === 'hiring_team' && !isPureCompanyView && loadingAi && members.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 text-slate-500 gap-3 bg-white rounded-2xl border border-amber-200/80 p-8 shadow-xs">
                <RefreshCw className="w-6 h-6 animate-spin text-[#D97706]" />
                <p className="text-xs font-semibold text-slate-800">
                  Analyzing {roster.length} contacts for {job.title}...
                </p>
                <p className="text-[11px] text-slate-500 max-w-xs text-center">
                  Identifying the primary hiring decision-maker and ranked backups from the requisition description.
                </p>
              </div>
            ) : activeTab === 'hiring_team' && !isPureCompanyView ? (
              members.length === 0 ? (
                <div className="py-16 text-center space-y-3 text-xs text-slate-500">
                  <div>No AI-recommended decision-makers matched this role.</div>
                  <button
                    type="button"
                    onClick={() => setActiveTab('all_contacts')}
                    className="px-4 py-2 rounded-xl btn-amber-soft text-xs font-semibold cursor-pointer"
                  >
                    Browse All {roster.length} Contacts
                  </button>
                </div>
              ) : (
                <div className="space-y-2.5">
                  {[...members]
                    .sort((a, b) => (a.rank || 99) - (b.rank || 99))
                    .map((member, idx) => {
                      const { person, whyThisPerson, pitchAngle, rank } = member;
                      const displayRank = rank || idx + 1;
                      const isPrimary = displayRank === 1;
                      const reasoning = (whyThisPerson || pitchAngle || '').trim();
                      const isEnriched = isRealFullDossier(person);
                      const isUnlocking = unlockingIds.has(person.id);

                      return (
                        <div
                          key={person.id}
                          className={`rounded-xl border p-3.5 flex items-center justify-between gap-3 shadow-2xs hover:border-amber-300/80 transition-colors ${
                            isPrimary ? 'bg-amber-50/20 border-amber-300/90' : 'bg-white border-amber-200/80'
                          }`}
                        >
                          <div className="flex items-start gap-3 min-w-0 flex-1">
                            <div className="relative shrink-0 mt-0.5">
                              <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-amber-100 to-amber-200/80 border border-amber-200/90 flex items-center justify-center text-amber-900 font-bold text-xs font-mono shadow-2xs">
                                {(person.full_name || 'C').slice(0, 2).toUpperCase()}
                              </div>
                              <span
                                className={`absolute -top-1.5 -left-1.5 min-w-[18px] h-[18px] px-0.5 rounded-full text-[9px] font-black flex items-center justify-center shadow-xs border border-white ${
                                  isPrimary ? 'bg-amber-500 text-white' : 'bg-slate-800 text-white'
                                }`}
                              >
                                #{displayRank}
                              </span>
                            </div>

                            <div className="space-y-0.5 min-w-0 flex-1">
                              <div className="flex items-center gap-2 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => onOpenDossier(person, job)}
                                  className="text-xs font-semibold text-slate-900 truncate font-mono hover:text-amber-700 cursor-pointer text-left"
                                >
                                  {person.full_name}
                                </button>
                                {isEnriched && (
                                  <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                                    <Sparkles className="w-2.5 h-2.5 text-emerald-600" />
                                    Enriched
                                  </span>
                                )}
                                {person.seniority && (
                                  <span className="text-[10px] uppercase tracking-wider text-slate-500 bg-slate-50 px-1.5 py-0.5 rounded border border-amber-200/80 font-semibold shrink-0">
                                    {person.seniority.replace('_', ' ')}
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-slate-600 truncate">{person.title}</p>
                              {person.location && <p className="text-[11px] text-slate-400 truncate">{person.location}</p>}

                              {person.work_email && (
                                <div className="flex items-center gap-1.5 pt-0.5">
                                  <span className="inline-flex items-center font-mono text-[11px] text-slate-700 bg-slate-50 px-2 py-0.5 rounded border border-amber-200/80">
                                    {person.work_email}
                                  </span>
                                  <button
                                    type="button"
                                    onClick={() => handleCopyEmail(person.work_email!)}
                                    className="p-0.5 text-slate-400 hover:text-slate-600 rounded transition-colors cursor-pointer"
                                    title="Copy email"
                                  >
                                    {copiedEmail === person.work_email ? (
                                      <Check className="w-3.5 h-3.5 text-amber-600" />
                                    ) : (
                                      <Copy className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                </div>
                              )}

                              {reasoning && (
                                <div className="flex items-start gap-1.5 pt-1 text-[11px] text-slate-700 leading-relaxed">
                                  <Sparkles className="w-3.5 h-3.5 text-amber-500 shrink-0 mt-0.5" />
                                  <div className="flex-1 min-w-0">
                                    <span className={expandedReasonIds.has(person.id) ? '' : 'line-clamp-2'}>
                                      {reasoning}
                                    </span>
                                    {reasoning.length > 90 && (
                                      <button
                                        type="button"
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          toggleReasonExpanded(person.id);
                                        }}
                                        className="ml-1 text-[10px] font-bold text-amber-600 hover:text-amber-800 hover:underline cursor-pointer inline-block"
                                      >
                                        {expandedReasonIds.has(person.id) ? 'Show less' : 'View more'}
                                      </button>
                                    )}
                                  </div>
                                </div>
                              )}
                            </div>
                          </div>

                          <div className="shrink-0 flex items-center gap-1.5">
                            {!isEnriched && (
                              <button
                                type="button"
                                disabled={isUnlocking}
                                onClick={() => handleUnlockInline(person)}
                                className="px-2.5 py-1.5 rounded-xl border border-amber-200 bg-white hover:bg-amber-50 text-amber-900 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                                title="Unlock contact details in background"
                              >
                                {isUnlocking ? (
                                  <Loader2 className="w-3 h-3 animate-spin" />
                                ) : (
                                  <Sparkles className="w-3 h-3 text-amber-600" />
                                )}
                                <span>{isUnlocking ? 'Unlocking' : 'Unlock'}</span>
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenDossier(person, job)}
                              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold text-white bg-gradient-to-r from-amber-600 via-orange-600 to-amber-700 hover:from-amber-700 hover:to-orange-800 shadow-xs hover:shadow transition-all cursor-pointer"
                              title="Unlock full contact details, email & dossier"
                            >
                              <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                              <span className="hidden sm:inline">View Full Detail</span>
                            </button>
                          </div>
                        </div>
                      );
                    })}
                </div>
              )
            ) : filteredRoster.length === 0 ? (
              <div className="py-12 text-center text-slate-400 text-xs bg-white rounded-xl border border-amber-200/80">
                No contacts found matching your search or seniority filter.
              </div>
            ) : (
              <div className="space-y-2.5">
                <div className="flex items-center justify-between text-xs text-slate-500 pb-1">
                  <span>
                    Showing {filteredRoster.length} of {roster.length} contacts
                    {selectedSeniority !== 'all' && ` • ${selectedSeniority.replace('_', ' ')}`}
                    {drawerSearch.trim() && ` • "${drawerSearch.trim()}"`}
                  </span>
                  {(selectedSeniority !== 'all' || drawerSearch.trim()) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedSeniority('all');
                        setDrawerSearch('');
                      }}
                      className="text-xs text-amber-600 hover:underline cursor-pointer font-medium"
                    >
                      Reset filters
                    </button>
                  )}
                </div>

                {filteredRoster.map((person) => {
                  const isEnriched = isRealFullDossier(person);
                  const isUnlocking = unlockingIds.has(person.id);
                  return (
                    <div
                      key={person.id}
                      className="rounded-xl border border-amber-200/80 bg-white p-3.5 flex items-center justify-between gap-3 shadow-2xs hover:border-amber-300/80 transition-colors"
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-amber-100 to-amber-200/80 border border-amber-200/90 flex items-center justify-center text-amber-900 font-bold text-xs font-mono shrink-0 shadow-2xs">
                          {(person.full_name || 'C').slice(0, 2).toUpperCase()}
                        </div>
                        <div className="space-y-0.5 min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <button
                              type="button"
                              onClick={() => onOpenDossier(person, isPureCompanyView ? undefined : job)}
                              className="text-xs font-semibold text-slate-900 truncate font-mono hover:text-amber-700 cursor-pointer text-left"
                            >
                              {person.full_name}
                            </button>
                            {isEnriched && (
                              <span className="inline-flex items-center gap-0.5 text-[9px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded border border-emerald-200">
                                <Sparkles className="w-2.5 h-2.5 text-emerald-600" />
                                Enriched
                              </span>
                            )}
                            {person.seniority && (
                              <span className="text-[10px] uppercase tracking-wider text-slate-500 bg-slate-50 px-1.5 py-0.5 rounded border border-amber-200/80 font-semibold">
                                {person.seniority.replace('_', ' ')}
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-600 truncate">{person.title}</p>
                          {person.location && <p className="text-[11px] text-slate-400 truncate">{person.location}</p>}
                          {person.work_email && (
                            <div className="flex items-center gap-1.5 pt-0.5">
                              <span className="inline-flex items-center font-mono text-[11px] text-slate-700 bg-slate-50 px-2 py-0.5 rounded border border-amber-200/80">
                                {person.work_email}
                              </span>
                              <button
                                type="button"
                                onClick={() => handleCopyEmail(person.work_email!)}
                                className="p-0.5 text-slate-400 hover:text-slate-600 rounded transition-colors cursor-pointer"
                              >
                                {copiedEmail === person.work_email ? (
                                  <Check className="w-3.5 h-3.5 text-amber-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 flex items-center gap-1.5">
                        {!isEnriched && (
                          <button
                            type="button"
                            disabled={isUnlocking}
                            onClick={() => handleUnlockInline(person)}
                            className="px-2.5 py-1.5 rounded-xl border border-amber-200 bg-white hover:bg-amber-50 text-amber-900 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            title="Unlock contact details"
                          >
                            {isUnlocking ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Sparkles className="w-3 h-3 text-amber-600" />
                            )}
                            <span>{isUnlocking ? 'Unlocking' : 'Unlock'}</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onOpenDossier(person, isPureCompanyView ? undefined : job)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold text-white bg-gradient-to-r from-amber-600 via-orange-600 to-amber-700 hover:from-amber-700 hover:to-orange-800 shadow-xs hover:shadow transition-all cursor-pointer"
                        >
                          <Sparkles className="w-3.5 h-3.5 text-amber-200" />
                          <span className="hidden sm:inline">View Full Detail</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
