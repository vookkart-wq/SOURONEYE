import React, { useEffect, useState } from 'react';
import {
  Briefcase,
  ExternalLink,
  Loader2,
  MapPin,
  RefreshCw,
  Sparkles,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { MasterJob } from '@shared/types';
import { hydrateJobOnServer } from '@/services/dataService';
import { formatRelativeTime } from '@shared/dateUtils';
import { CompanyLogo } from './CompanyLogo';

interface JobDetailsDrawerProps {
  job: MasterJob | null;
  onClose: () => void;
  onOpenHiringTeam: (job: MasterJob) => void;
  onOpenOutreach: (jobId: string, personId?: string) => void;
  onJobUpdated?: (job: MasterJob) => void;
}

export const JobDetailsDrawer: React.FC<JobDetailsDrawerProps> = ({
  job,
  onClose,
  onOpenHiringTeam,
  onOpenOutreach,
  onJobUpdated
}) => {
  const [currentJob, setCurrentJob] = useState<MasterJob | null>(job);
  const [hydrating, setHydrating] = useState(false);

  useEffect(() => {
    setCurrentJob(job);
    if (job && (!job.description || job.description.trim().length < 40)) {
      setHydrating(true);
      hydrateJobOnServer(job.id)
        .then((updated) => {
          if (updated) {
            setCurrentJob({ ...job, ...updated });
            onJobUpdated?.({ ...job, ...updated });
          }
        })
        .catch(() => {})
        .finally(() => setHydrating(false));
    }
  }, [job?.id]);

  if (!currentJob) return null;

  const handleManualHydrate = async () => {
    setHydrating(true);
    try {
      const updated = await hydrateJobOnServer(currentJob.id);
      if (updated) {
        const merged = { ...currentJob, ...updated };
        setCurrentJob(merged);
        onJobUpdated?.(merged);
        toast.success('Job spec refreshed & AI-classified');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to hydrate job');
    } finally {
      setHydrating(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-amber-200 flex flex-col">
        {/* Header */}
        <div className="p-5 border-b border-amber-100 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <CompanyLogo
              logoUrl={currentJob.company_logo}
              domain={currentJob.company_domain}
              name={currentJob.company_name}
              size="lg"
            />
            <div className="min-w-0">
              <h2 className="text-lg font-bold text-slate-900 leading-snug">{currentJob.title}</h2>
              <div className="text-xs text-slate-600 mt-1 flex flex-wrap items-center gap-2">
                <span className="font-semibold text-slate-800">{currentJob.company_name}</span>
                <span className="flex items-center gap-1">
                  <MapPin className="w-3.5 h-3.5 text-slate-400" />
                  {currentJob.location}
                </span>
                <span className="font-mono text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                  {formatRelativeTime(currentJob.posted_date, currentJob.posted_date_relative)}
                </span>
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Actions */}
        <div className="px-5 py-3 bg-amber-50/40 border-b border-amber-100 flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenHiringTeam(currentJob)}
            className="px-3.5 py-2 rounded-xl btn-amber-primary text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Users className="w-3.5 h-3.5" />
            Find Hiring Team
          </button>
          <button
            type="button"
            onClick={() => onOpenOutreach(currentJob.id)}
            className="px-3.5 py-2 rounded-xl btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5" />
            Draft Outreach
          </button>
          <button
            type="button"
            onClick={handleManualHydrate}
            disabled={hydrating}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {hydrating ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh Spec
          </button>
          <a
            href={currentJob.job_url}
            target="_blank"
            rel="noopener noreferrer"
            className="ml-auto px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:text-amber-700 flex items-center gap-1.5"
          >
            LinkedIn
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* AI Classification Badges */}
          <div className="flex flex-wrap gap-2">
            {[
              currentJob.workplace_type,
              currentJob.seniority_level,
              currentJob.department,
              currentJob.employment_type,
              currentJob.country_region,
              currentJob.min_years_experience ? `${currentJob.min_years_experience}+ yrs exp` : null,
              currentJob.applicants
            ]
              .filter(Boolean)
              .map((tag, i) => (
                <span
                  key={i}
                  className="px-2.5 py-1 rounded-lg bg-slate-100 border border-slate-200 text-xs font-medium text-slate-700"
                >
                  {tag}
                </span>
              ))}
          </div>

          {/* Direct Job Poster Card */}
          {currentJob.job_poster?.name && (
            <div className="p-4 rounded-xl bg-amber-50/70 border border-amber-200 flex items-center justify-between gap-3">
              <div>
                <div className="text-[10px] font-bold uppercase tracking-wider text-amber-800">
                  Direct LinkedIn Job Poster
                </div>
                <div className="text-sm font-bold text-slate-900 mt-0.5">{currentJob.job_poster.name}</div>
                {currentJob.job_poster.title && (
                  <div className="text-xs text-slate-600">{currentJob.job_poster.title}</div>
                )}
              </div>
              {currentJob.job_poster.profile_url && (
                <a
                  href={currentJob.job_poster.profile_url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-3 py-1.5 rounded-lg bg-white border border-amber-300 text-xs font-semibold text-amber-800 hover:bg-amber-50"
                >
                  View Profile
                </a>
              )}
            </div>
          )}

          {/* Description */}
          <div>
            <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2 flex items-center gap-1.5">
              <Briefcase className="w-3.5 h-3.5 text-amber-600" />
              Role Specification
            </h3>
            {hydrating && !currentJob.description ? (
              <div className="py-12 flex items-center justify-center gap-2 text-xs text-slate-500">
                <Loader2 className="w-4 h-4 animate-spin text-amber-600" />
                Fetching full job description via residential proxy…
              </div>
            ) : (
              <div className="text-sm text-slate-700 leading-relaxed whitespace-pre-wrap bg-slate-50/70 rounded-xl border border-slate-200/80 p-4">
                {currentJob.description || 'No description captured yet. Click "Refresh Spec" to fetch live details.'}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
