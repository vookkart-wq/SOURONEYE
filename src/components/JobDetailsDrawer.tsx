import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  Briefcase,
  Building2,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  Layers,
  MapPin,
  RefreshCw,
  Sparkles,
  Target,
  UserCheck,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { MasterJob } from '@shared/types';
import { fetchCompanyPeople, hydrateJobOnServer } from '@/services/dataService';
import { rankHiringTeam } from '@/services/aiService';
import { supabase } from '@/lib/supabase';
import { formatRelativeTime } from '@shared/dateUtils';
import { CompanyLogo } from './CompanyLogo';

interface JobDetailsDrawerProps {
  job: MasterJob | null;
  onClose: () => void;
  onOpenHiringTeam: (job: MasterJob) => void;
  onJobUpdated?: (job: MasterJob) => void;
}

function inferSeniorityFromTitle(title: string): string | undefined {
  if (!title) return undefined;
  const t = title.toLowerCase();
  if (t.includes('intern') || t.includes('co-op') || t.includes('trainee') || t.includes('fellow')) {
    return 'Internship';
  }
  if (t.includes('director') || t.includes('head of') || t.includes('head,')) {
    return 'Director';
  }
  if (
    t.includes('vp') ||
    t.includes('vice president') ||
    t.includes('chief') ||
    t.includes('c-level') ||
    t.includes('cto') ||
    t.includes('ceo') ||
    t.includes('cfo') ||
    t.includes('president')
  ) {
    return 'Executive';
  }
  if (
    t.includes('senior') ||
    t.includes('sr.') ||
    t.includes('sr ') ||
    t.includes('lead') ||
    t.includes('staff') ||
    t.includes('principal') ||
    t.includes('architect') ||
    t.includes('manager')
  ) {
    return 'Mid-Senior level';
  }
  return undefined;
}

function formatDescriptionText(text: string): string {
  if (!text) return '';
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&#x27;/gi, "'");
}

export const JobDetailsDrawer: React.FC<JobDetailsDrawerProps> = ({
  job,
  onClose,
  onOpenHiringTeam,
  onJobUpdated
}) => {
  const [currentJob, setCurrentJob] = useState<MasterJob | null>(job);
  const [hydrating, setHydrating] = useState(false);
  const [hydrateError, setHydrateError] = useState<string | null>(null);
  const [companySnapshot, setCompanySnapshot] = useState<{
    headquarters?: string | null;
    description?: string | null;
    employee_range?: string | null;
    industry?: string | null;
  } | null>(null);

  const prewarmTargetContacts = async (activeJob: MasterJob, cancelledRef: { cancelled: boolean }) => {
    const existing = activeJob.ai_target_contacts || activeJob.jev_raw?.ai_target_contacts;
    const isRealAi = existing?.primary && !existing.model_used?.includes('algorithmic');
    if (isRealAi || !activeJob.company_id) return;

    try {
      const people = await fetchCompanyPeople(activeJob.company_id);
      if (cancelledRef.cancelled || people.length === 0) return;
      const ranked = await rankHiringTeam(
        activeJob,
        people,
        activeJob.company_linkedin_headcount,
        activeJob.company_employee_range,
        false
      );
      if (!cancelledRef.cancelled && ranked.savedTargetContacts) {
        const merged = { ...activeJob, ai_target_contacts: ranked.savedTargetContacts };
        setCurrentJob(merged);
        onJobUpdated?.(merged);
      }
    } catch {
      // Non-blocking background pre-warm
    }
  };

  useEffect(() => {
    setCurrentJob(job);
    setHydrateError(null);
    setCompanySnapshot(null);

    if (!job) return;
    const cancelledRef = { cancelled: false };

    if (job.company_id) {
      supabase
        .from('master_companies')
        .select('headquarters, description, employee_range, industry')
        .eq('id', job.company_id)
        .maybeSingle()
        .then(({ data }) => {
          if (!cancelledRef.cancelled && data) setCompanySnapshot(data);
        });
    }

    if (!job.description || job.description.trim().length < 40) {
      setHydrating(true);
      hydrateJobOnServer(job.id)
        .then((updated) => {
          if (cancelledRef.cancelled) return;
          if (updated && updated.description) {
            const merged = { ...job, ...updated };
            setCurrentJob(merged);
            onJobUpdated?.(merged);
            setHydrateError(null);
            prewarmTargetContacts(merged, cancelledRef);
          } else {
            setHydrateError('LinkedIn job posting is temporarily unavailable or could not be scraped.');
          }
        })
        .catch((err: any) => {
          if (!cancelledRef.cancelled) {
            setHydrateError(err?.message || 'Could not fetch job posting from LinkedIn');
          }
        })
        .finally(() => {
          if (!cancelledRef.cancelled) setHydrating(false);
        });
    } else {
      prewarmTargetContacts(job, cancelledRef);
    }

    return () => {
      cancelledRef.cancelled = true;
    };
  }, [job?.id]);

  useEffect(() => {
    if (!currentJob) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentJob, onClose]);

  if (!currentJob) return null;

  const handleManualHydrate = async () => {
    setHydrating(true);
    setHydrateError(null);
    try {
      const updated = await hydrateJobOnServer(currentJob.id);
      if (updated && updated.description) {
        const merged = { ...currentJob, ...updated };
        setCurrentJob(merged);
        onJobUpdated?.(merged);
        toast.success('Job description refreshed');
        prewarmTargetContacts(merged, { cancelled: false });
      } else {
        setHydrateError('Could not retrieve job description from LinkedIn.');
      }
    } catch (err: any) {
      const msg = err?.message || 'Failed to load job details';
      setHydrateError(msg);
      toast.error(msg);
    } finally {
      setHydrating(false);
    }
  };

  const criteria = currentJob.criteria || {};
  const targetContacts = currentJob.ai_target_contacts || currentJob.jev_raw?.ai_target_contacts;

  return (
    <div className="fixed inset-0 z-50 overflow-hidden flex justify-end">
      <div
        className="fixed inset-0 bg-slate-900/40 backdrop-blur-xs transition-opacity duration-300"
        onClick={onClose}
      />

      <div className="relative z-10 w-full max-w-3xl bg-white shadow-2xl flex flex-col h-full overflow-hidden border-l border-amber-200/80 font-sans">
        {/* Top Header Bar */}
        <div className="p-5 border-b border-amber-200/80 bg-white shrink-0">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-start space-x-3.5 min-w-0">
              <CompanyLogo
                logoUrl={currentJob.company_logo}
                domain={currentJob.company_domain}
                name={currentJob.company_name}
                size="lg"
              />
              <div className="min-w-0">
                <div className="flex items-center space-x-2">
                  <span className="font-semibold text-xs text-[#64748B] truncate">
                    {currentJob.company_name || 'Target Account'}
                  </span>
                  {currentJob.company_domain && (
                    <span className="text-[10px] text-[#94A3B8] font-mono shrink-0">
                      • {currentJob.company_domain}
                    </span>
                  )}
                </div>
                <h2 className="text-lg font-bold text-[#1E293B] leading-tight mt-0.5 truncate">
                  {currentJob.title}
                </h2>
                <div className="flex flex-wrap items-center gap-2 mt-2">
                  <span className="inline-flex items-center space-x-1 text-xs text-[#64748B]">
                    <MapPin className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                    <span>{currentJob.location || 'Worldwide'}</span>
                  </span>
                  <span className="inline-flex items-center space-x-1 text-xs text-[#64748B] font-mono">
                    <Clock className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                    <span>{formatRelativeTime(currentJob.posted_date, currentJob.posted_date_relative)}</span>
                  </span>
                  {currentJob.applicants && (
                    <span className="inline-flex items-center space-x-1 text-[11px] font-medium text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full border border-emerald-200">
                      <span>{currentJob.applicants}</span>
                    </span>
                  )}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-lg text-[#64748B] hover:text-[#1E293B] hover:bg-slate-100 transition-all cursor-pointer shrink-0"
              title="Close drawer (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>

          {/* Action Toolbar */}
          <div className="flex items-center justify-between gap-3 mt-4 pt-4 border-t border-amber-100/80">
            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onOpenHiringTeam(currentJob);
                }}
                className="inline-flex items-center space-x-2 px-4 py-2 text-xs font-bold text-white bg-gradient-to-r from-amber-600 via-orange-600 to-amber-700 hover:from-amber-700 hover:to-orange-800 rounded-xl transition-all shadow-xs hover:shadow-md cursor-pointer group"
              >
                <Sparkles className="w-4 h-4 text-amber-200 group-hover:rotate-12 transition-transform" />
                <span>Find relevant people</span>
              </button>

              <button
                type="button"
                onClick={handleManualHydrate}
                disabled={hydrating}
                className="inline-flex items-center space-x-1.5 px-3 py-2 text-xs font-medium text-slate-600 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-xl transition-colors cursor-pointer disabled:opacity-50"
                title="Refresh live LinkedIn job spec"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${hydrating ? 'animate-spin text-[#D97706]' : ''}`} />
                <span>Refresh</span>
              </button>
            </div>

            <a
              href={currentJob.job_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-medium text-[#0A66C2] bg-[#F0F7FE] hover:bg-[#0A66C2] hover:text-white border border-[#D0E8FD] rounded-lg transition-all cursor-pointer shadow-2xs"
            >
              <span>LinkedIn Page</span>
              <ExternalLink className="w-3 h-3 shrink-0" />
            </a>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {/* 4 LinkedIn Criteria Tiles */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="p-3 bg-[#F8FAFC] rounded-xl border border-amber-200/80">
              <div className="flex items-center space-x-1.5 text-[11px] font-semibold text-[#64748B]">
                <Briefcase className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Seniority Level</span>
              </div>
              <div className="text-xs font-bold text-[#1E293B] mt-1 truncate">
                {currentJob.seniority_level && currentJob.seniority_level !== 'Not Applicable'
                  ? currentJob.seniority_level
                  : criteria['Seniority level'] && criteria['Seniority level'] !== 'Not Applicable'
                  ? criteria['Seniority level']
                  : inferSeniorityFromTitle(currentJob.title) || 'Mid-Senior level'}
              </div>
            </div>

            <div className="p-3 bg-[#F8FAFC] rounded-xl border border-amber-200/80">
              <div className="flex items-center space-x-1.5 text-[11px] font-semibold text-[#64748B]">
                <Clock className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Employment Type</span>
              </div>
              <div className="text-xs font-bold text-[#1E293B] mt-1 truncate">
                {currentJob.employment_type || criteria['Employment type'] || 'Full-time'}
              </div>
            </div>

            <div className="p-3 bg-[#F8FAFC] rounded-xl border border-amber-200/80">
              <div className="flex items-center space-x-1.5 text-[11px] font-semibold text-[#64748B]">
                <Layers className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Department</span>
              </div>
              <div className="text-xs font-bold text-[#1E293B] mt-1 truncate">
                {currentJob.department || criteria['Job function'] || 'Engineering & IT'}
              </div>
            </div>

            <div className="p-3 bg-[#F8FAFC] rounded-xl border border-amber-200/80">
              <div className="flex items-center space-x-1.5 text-[11px] font-semibold text-[#64748B]">
                <Building2 className="w-3.5 h-3.5 text-[#D97706]" />
                <span>Industry</span>
              </div>
              <div className="text-xs font-bold text-[#1E293B] mt-1 truncate">
                {currentJob.industries || criteria['Industries'] || companySnapshot?.industry || 'Technology'}
              </div>
            </div>
          </div>

          {/* Cached AI Target Contact Preview */}
          {targetContacts?.primary && (
            <div className="p-4 rounded-2xl bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-white border border-amber-300/90 space-y-2.5 shadow-2xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-1.5 text-xs font-bold text-amber-950">
                  <Target className="w-4 h-4 text-[#D97706]" />
                  <span>AI-Recommended Reach-Out Target</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onOpenHiringTeam(currentJob);
                  }}
                  className="text-[11px] font-bold text-[#D97706] hover:underline cursor-pointer flex items-center space-x-1"
                >
                  <span>View All Targets ({1 + (targetContacts.backups?.length || 0)})</span>
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex items-center justify-between gap-3 pt-0.5">
                <div>
                  <div className="text-xs font-bold text-[#1E293B]">
                    {targetContacts.primary.name && !targetContacts.primary.name.includes('*')
                      ? targetContacts.primary.name
                      : targetContacts.primary.title}
                  </div>
                  <div className="text-[11px] text-[#64748B]">
                    {targetContacts.primary.title}
                    {targetContacts.primary.location && ` • ${targetContacts.primary.location}`}
                  </div>
                </div>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-200 shrink-0">
                  Primary Contact
                </span>
              </div>
              {targetContacts.primary.reason && (
                <p className="text-[11px] text-slate-700 leading-relaxed font-medium bg-white/80 p-2.5 rounded-xl border border-amber-200/60">
                  "{targetContacts.primary.reason}"
                </p>
              )}
            </div>
          )}

          {/* Direct Job Poster Card */}
          {currentJob.job_poster?.name && (
            <div className="p-4 rounded-2xl bg-gradient-to-r from-amber-50/60 via-orange-50/40 to-slate-50 border border-amber-200/80 space-y-3 shadow-2xs">
              <div className="flex items-center justify-between">
                <div className="flex items-center space-x-1.5 text-xs font-bold text-amber-900">
                  <UserCheck className="w-4 h-4 text-[#D97706]" />
                  <span>Meet the hiring team</span>
                </div>
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-amber-100/80 text-amber-800 border border-amber-200">
                  Direct Job Poster
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center space-x-3 min-w-0">
                  {currentJob.job_poster.photo_url ? (
                    <img
                      src={currentJob.job_poster.photo_url}
                      alt={currentJob.job_poster.name}
                      className="w-12 h-12 rounded-full object-cover border-2 border-white shadow-xs shrink-0"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-[#D97706] text-white font-bold text-sm flex items-center justify-center border-2 border-white shadow-xs shrink-0">
                      {currentJob.job_poster.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <h4 className="text-sm font-bold text-[#1E293B] truncate">{currentJob.job_poster.name}</h4>
                    {currentJob.job_poster.title && (
                      <p className="text-xs text-[#64748B] truncate">{currentJob.job_poster.title}</p>
                    )}
                  </div>
                </div>
                {currentJob.job_poster.profile_url && (
                  <a
                    href={currentJob.job_poster.profile_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#0A66C2] hover:bg-[#084e96] rounded-lg shrink-0"
                  >
                    <span>Profile</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                )}
              </div>
            </div>
          )}

          {/* Scrape Failure Error Card */}
          {hydrateError && !currentJob.description && !hydrating && (
            <div className="p-5 rounded-2xl bg-amber-50 border border-amber-200 text-amber-900 space-y-3">
              <div className="flex items-center space-x-2">
                <AlertCircle className="w-5 h-5 text-amber-600 shrink-0" />
                <h4 className="font-semibold text-sm">Could not load job description</h4>
              </div>
              <p className="text-xs text-amber-800 leading-relaxed">{hydrateError}</p>
              <div className="flex items-center space-x-3 pt-1">
                <button
                  type="button"
                  onClick={handleManualHydrate}
                  className="px-3 py-1.5 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 rounded-lg transition-colors cursor-pointer"
                >
                  Retry
                </button>
                <a
                  href={currentJob.job_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center space-x-1 text-xs font-medium text-amber-900 underline hover:text-amber-950"
                >
                  <span>Open directly on LinkedIn</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          )}

          {/* Full Job Description */}
          <div className="space-y-3">
            <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-2">
              <FileText className="w-4 h-4 text-[#D97706]" />
              <h3 className="font-bold text-sm text-[#1E293B]">About the job</h3>
            </div>

            {hydrating && !currentJob.description ? (
              <div className="p-4 rounded-xl bg-slate-50 border border-amber-200/80 flex items-center space-x-3 text-xs text-slate-600">
                <RefreshCw className="w-4 h-4 animate-spin text-amber-600" />
                <span>Loading full job description from LinkedIn…</span>
              </div>
            ) : (
              <div className="text-xs leading-relaxed text-[#334155] whitespace-pre-line bg-slate-50/50 p-5 rounded-2xl border border-amber-200/80 font-sans selection:bg-amber-100">
                {formatDescriptionText(currentJob.description || '') ||
                  'No job description captured yet. Click "Refresh" above to pull live details from LinkedIn.'}
              </div>
            )}
          </div>

          {/* About the Company Snapshot */}
          {companySnapshot && (companySnapshot.description || companySnapshot.headquarters || companySnapshot.industry) && (
            <div className="p-4 rounded-2xl bg-white border border-amber-200/80 space-y-2 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <h4 className="font-bold text-xs text-[#1E293B] flex items-center space-x-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>About {currentJob.company_name}</span>
                </h4>
                {companySnapshot.headquarters && (
                  <span className="text-[11px] text-[#64748B] flex items-center space-x-1">
                    <MapPin className="w-3 h-3 text-[#94A3B8]" />
                    <span>{companySnapshot.headquarters}</span>
                  </span>
                )}
              </div>

              {companySnapshot.description && (
                <p className="text-[11px] text-[#64748B] leading-relaxed line-clamp-3">
                  {companySnapshot.description}
                </p>
              )}

              <div className="flex items-center space-x-4 pt-1 text-[11px] text-[#64748B]">
                {(companySnapshot.employee_range || currentJob.company_employee_range) && (
                  <span>
                    Size:{' '}
                    <strong className="text-[#1E293B] font-mono">
                      {companySnapshot.employee_range || currentJob.company_employee_range}
                    </strong>
                  </span>
                )}
                {companySnapshot.industry && (
                  <span>
                    Industry: <strong className="text-[#1E293B]">{companySnapshot.industry}</strong>
                  </span>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
