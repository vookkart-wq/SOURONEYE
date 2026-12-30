import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  Building2,
  Clock,
  ExternalLink,
  MapPin,
  Pause,
  Play,
  RefreshCw,
  ShieldCheck,
  Zap
} from 'lucide-react';
import { toast } from 'sonner';
import {
  fetchJobsList,
  fetchTopHiringAccountsList,
  recountMetricsSummary
} from '@/services/dataService';
import type { MasterCompany, MasterJob, RadarBucket, RadarMetrics } from '@shared/types';
import { formatCompactNumber, formatRelativeTime } from '@shared/dateUtils';
import { CompanyLogo } from './CompanyLogo';

interface OverviewDashboardProps {
  metrics: RadarMetrics | null;
  totalPeopleCount?: number;
  loading: boolean;
  selectedClientId: string | null;
  clientName?: string;
  viewMode?: 'admin' | 'client';
  isSuperAdmin: boolean;
  refreshTrigger?: number;
  onRefresh?: () => void;
  onNavigateToJobs: (bucket?: RadarBucket, companySearch?: string) => void;
  onNavigateToCompanies: () => void;
  onNavigateToTopHiring: () => void;
  onOpenJobDetails: (job: MasterJob) => void;
}

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  metrics,
  loading,
  selectedClientId,
  viewMode,
  isSuperAdmin,
  refreshTrigger = 0,
  onRefresh,
  onNavigateToJobs,
  onNavigateToCompanies,
  onNavigateToTopHiring,
  onOpenJobDetails
}) => {
  const effectiveViewMode: 'admin' | 'client' = viewMode || (isSuperAdmin && !selectedClientId ? 'admin' : 'client');

  const [topCompanies, setTopCompanies] = useState<MasterCompany[]>([]);
  const [recentJobs, setRecentJobs] = useState<MasterJob[]>([]);
  const [loadingTop, setLoadingTop] = useState(false);
  const [loadingJobs, setLoadingJobs] = useState(false);

  const [isManualPaused, setIsManualPaused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollPosRef = useRef<number>(0);

  const [recounting, setRecounting] = useState(false);

  const handleRecount = async () => {
    setRecounting(true);
    try {
      await recountMetricsSummary(selectedClientId);
      onRefresh?.();
      toast.success('Summary counts refreshed');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to recount summary metrics');
    } finally {
      setRecounting(false);
    }
  };

  const loadData = useCallback(() => {
    setLoadingTop(true);
    fetchTopHiringAccountsList({ clientId: selectedClientId, pageSize: 8 })
      .then((res) => setTopCompanies(res.companies))
      .finally(() => setLoadingTop(false));

    setLoadingJobs(true);
    fetchJobsList({ bucket: 'today', clientId: selectedClientId, pageSize: 50 })
      .then((res) => {
        setRecentJobs(res.jobs);
        scrollPosRef.current = 0;
        if (scrollRef.current) scrollRef.current.scrollTop = 0;
      })
      .finally(() => setLoadingJobs(false));
  }, [selectedClientId]);

  useEffect(() => {
    loadData();
  }, [loadData, refreshTrigger]);

  const handleContainerScroll = () => {
    if ((isHovered || isManualPaused) && scrollRef.current) {
      scrollPosRef.current = scrollRef.current.scrollTop;
    }
  };

  const shouldScroll = !isHovered && !isManualPaused && recentJobs.length > 0;
  const displayJobs = recentJobs.length >= 3 ? [...recentJobs, ...recentJobs] : recentJobs;

  useEffect(() => {
    const container = scrollRef.current;
    if (!container || !shouldScroll) return;

    let animationId: number;
    let lastTime = performance.now();
    const speed = 36;

    const animate = (currentTime: number) => {
      const delta = (currentTime - lastTime) / 1000;
      lastTime = currentTime;

      if (container && container.scrollHeight > container.clientHeight) {
        const maxScroll = container.scrollHeight - container.clientHeight;
        scrollPosRef.current += speed * delta;

        if (recentJobs.length >= 4) {
          const halfScroll = container.scrollHeight / 2;
          if (halfScroll <= maxScroll) {
            if (scrollPosRef.current >= halfScroll) {
              scrollPosRef.current -= halfScroll;
            }
          } else if (scrollPosRef.current >= maxScroll - 2) {
            scrollPosRef.current = 0;
          }
        } else if (scrollPosRef.current >= maxScroll - 2) {
          scrollPosRef.current = 0;
        }

        container.scrollTop = Math.floor(scrollPosRef.current);
      }

      animationId = requestAnimationFrame(animate);
    };

    animationId = requestAnimationFrame(animate);
    return () => cancelAnimationFrame(animationId);
  }, [shouldScroll, recentJobs]);

  const activeCount = metrics?.activePoolCompanies ?? 0;
  const totalTarget = selectedClientId
    ? metrics?.clientTamCompanies ?? 0
    : metrics?.totalMasterCompanies ?? 0;
  const activePercent = totalTarget > 0 ? Math.round((activeCount / totalTarget) * 100) : 0;

  return (
    <div className="space-y-6 pb-8">
      {/* 24h Summary Freshness Strip + Manual Recount */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#64748B]">
        <div className="flex items-center gap-1.5">
          {metrics?.refreshedAt && (
            <>
              <Clock className="w-3.5 h-3.5 text-amber-600" />
              <span>Updated {formatRelativeTime(metrics.refreshedAt)}</span>
            </>
          )}
        </div>
        {isSuperAdmin && effectiveViewMode === 'admin' && (
          <button
            type="button"
            disabled={recounting}
            onClick={handleRecount}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white hover:bg-amber-50 border border-amber-200/80 text-amber-800 font-semibold transition-colors cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 text-amber-600 ${recounting ? 'animate-spin' : ''}`} />
            <span>{recounting ? 'Recounting…' : 'Recount Now'}</span>
          </button>
        )}
      </div>

      {/* 5-Card KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-5 gap-3.5">
        {/* 1. Monitored ICP */}
        <div
          onClick={onNavigateToCompanies}
          className="soft-card p-4 cursor-pointer group"
          title={`${activeCount.toLocaleString()} active in pool out of ${totalTarget.toLocaleString()} target accounts (${activePercent}%)`}
        >
          <div className="flex items-center justify-between text-[#64748B] mb-2.5">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Monitored ICP</span>
            <Building2 className="w-4 h-4 text-[#64748B] group-hover:text-amber-600 transition-colors" />
          </div>
          <div className="flex items-baseline justify-between gap-1.5">
            <div className="text-2xl font-bold tabular-nums tracking-tight text-[#1E293B] truncate whitespace-nowrap">
              {loading ? '…' : formatCompactNumber(activeCount)}
            </div>
            {!loading && totalTarget > 0 && (
              <span className="text-xs font-bold px-2 py-0.5 rounded-full bg-amber-50/80 text-amber-600 border border-amber-200 shrink-0 tabular-nums">
                {activePercent}%
              </span>
            )}
          </div>
          <div className="text-[11px] text-[#64748B] mt-1.5 flex items-center justify-between truncate">
            <div className="flex items-center gap-1 truncate">
              <span className="text-amber-600 font-medium">{activePercent}% in active pool</span>
              <span className="truncate">tracking</span>
            </div>
            {effectiveViewMode === 'admin' && (metrics?.blacklistedCompanies || 0) > 0 && (
              <span className="text-[10px] text-[#94A3B8] shrink-0 ml-1" title="Excluded inactive domains">
                ({formatCompactNumber(metrics?.blacklistedCompanies)} 404s)
              </span>
            )}
          </div>
        </div>

        {/* 2. Today < 24h */}
        <div
          onClick={() => onNavigateToJobs('today')}
          className="soft-card p-4 cursor-pointer group"
          title={`${(metrics?.jobsToday || 0).toLocaleString()} fresh jobs today`}
        >
          <div className="flex items-center justify-between text-[#64748B] mb-2.5">
            <span className="text-[11px] uppercase tracking-wider font-semibold flex items-center gap-1.5">
              <span className="w-1.5 h-1.5 rounded-full bg-amber-600 inline-block" />
              Today &lt; 24h
            </span>
            <Zap className="w-4 h-4 text-[#64748B] group-hover:text-amber-600 transition-colors" />
          </div>
          <div className="text-2xl font-bold tabular-nums tracking-tight text-[#1E293B] truncate whitespace-nowrap">
            {loading ? '…' : formatCompactNumber(metrics?.jobsToday || 0)}
          </div>
          <div className="text-[11px] text-[#64748B] mt-1.5 truncate">Posted in last 24h</div>
        </div>

        {/* 3. Past 7 Days */}
        <div
          onClick={() => onNavigateToJobs('week')}
          className="soft-card p-4 cursor-pointer group"
          title={`${(metrics?.jobsWeek || 0).toLocaleString()} requisitions in past 7 days`}
        >
          <div className="flex items-center justify-between text-[#64748B] mb-2.5">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Past 7 Days</span>
            <Clock className="w-4 h-4 text-[#64748B] group-hover:text-amber-600 transition-colors" />
          </div>
          <div className="text-2xl font-bold tabular-nums tracking-tight text-[#1E293B] truncate whitespace-nowrap">
            {loading ? '…' : formatCompactNumber(metrics?.jobsWeek || 0)}
          </div>
          <div className="text-[11px] text-[#64748B] mt-1.5 truncate">Posted in last 7 days</div>
        </div>

        {/* 4. Stalled > 30d */}
        <div
          onClick={() => onNavigateToJobs('older')}
          className="soft-card p-4 cursor-pointer group"
          title={`${(metrics?.jobsOlder || 0).toLocaleString()} stalled roles (>30 days)`}
        >
          <div className="flex items-center justify-between text-[#64748B] mb-2.5">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Stalled &gt; 30d</span>
            <Clock className="w-4 h-4 text-[#64748B] group-hover:text-amber-600 transition-colors" />
          </div>
          <div className="text-2xl font-bold tabular-nums tracking-tight text-[#1E293B] truncate whitespace-nowrap">
            {loading ? '…' : formatCompactNumber(metrics?.jobsOlder || 0)}
          </div>
          <div className="text-[11px] text-[#64748B] mt-1.5 truncate">Older than 30 days</div>
        </div>

        {/* 5. Total Signals */}
        <div
          onClick={() => onNavigateToJobs('all')}
          className="soft-card p-4 cursor-pointer group"
          title={`${(metrics?.totalJobs || 0).toLocaleString()} total active requisitions`}
        >
          <div className="flex items-center justify-between text-[#64748B] mb-2.5">
            <span className="text-[11px] uppercase tracking-wider font-semibold">Total Signals</span>
            <Briefcase className="w-4 h-4 text-[#64748B] group-hover:text-amber-600 transition-colors" />
          </div>
          <div className="text-2xl font-bold tabular-nums tracking-tight text-[#1E293B] truncate whitespace-nowrap">
            {loading ? '…' : formatCompactNumber(metrics?.totalJobs || 0)}
          </div>
          <div className="text-[11px] text-[#64748B] mt-1.5 truncate">Total active jobs</div>
        </div>
      </div>

      {/* 2-Column Intelligence Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
        {/* Top Hiring Accounts */}
        <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs flex flex-col h-[540px] overflow-hidden">
          <div className="p-4 border-b border-amber-200/80 flex items-center justify-between bg-white shrink-0">
            <div className="flex items-center space-x-3">
              <div className="w-8 h-8 rounded-lg bg-amber-50/80 border border-amber-200 flex items-center justify-center text-amber-600 shrink-0">
                <Building2 className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold tracking-tight text-[#1E293B]">Top Hiring Accounts</h3>
                <p className="text-[11px] text-[#64748B]">Employers with highest active requisitions</p>
              </div>
            </div>
            <button
              type="button"
              onClick={onNavigateToTopHiring}
              className="text-xs font-semibold text-amber-600 hover:underline flex items-center space-x-1 cursor-pointer"
            >
              <span>View All</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto divide-y divide-amber-100/60">
            {loadingTop ? (
              <div className="p-12 text-center text-xs text-[#64748B] font-mono">Loading hiring accounts…</div>
            ) : topCompanies.length === 0 ? (
              <div className="p-12 text-center text-xs text-[#64748B]">
                No requisitions detected in this scope yet. Requisitions populate continuously as daily sweeps run.
              </div>
            ) : (
              topCompanies.map((comp, idx) => (
                <div
                  key={comp.id}
                  onClick={() => onNavigateToJobs('all', comp.name)}
                  className="p-3.5 bg-white hover:bg-[#F8FAFC] transition-colors flex items-center justify-between group cursor-pointer"
                >
                  <div className="flex items-center space-x-3 truncate">
                    <span className="text-[11px] font-mono font-bold text-[#94A3B8] w-5 text-center shrink-0">
                      #{idx + 1}
                    </span>
                    <CompanyLogo logoUrl={comp.logo_url} domain={comp.domain} name={comp.name} size="sm" />
                    <div className="truncate">
                      <h4 className="text-xs font-bold text-[#1E293B] truncate group-hover:text-amber-600 transition-colors">
                        {comp.name}
                      </h4>
                      <p className="text-[11px] text-[#64748B] truncate">
                        {comp.domain || comp.industry || 'Active Account'}
                        {comp.employee_range ? ` • ${comp.employee_range} emp` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center space-x-2 shrink-0 ml-3">
                    <span className="text-xs font-mono font-semibold px-2.5 py-0.5 rounded-full bg-amber-50/80 text-amber-700 border border-amber-200">
                      {formatCompactNumber(comp.job_count || 0)} roles
                    </span>
                    <ArrowRight className="w-3.5 h-3.5 text-slate-400 group-hover:text-amber-600 transition-colors" />
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Live Hiring Radar (<24h Auto-Scrolling Stream) */}
        <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs flex flex-col h-[540px] overflow-hidden">
          <div className="p-4 border-b border-amber-200/80 flex items-center justify-between bg-white shrink-0">
            <div className="flex items-center space-x-3">
              <div className="w-8 h-8 rounded-lg bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-600 shrink-0 relative">
                <span className="animate-ping absolute inline-flex h-2 w-2 rounded-full bg-amber-600 opacity-75" />
                <Zap className="w-4 h-4 text-amber-600 relative z-10" />
              </div>
              <div>
                <h3 className="text-sm font-bold tracking-tight text-[#1E293B]">Most Recent Jobs</h3>
                <p className="text-[11px] text-[#64748B]">Live auto-scrolling feed of today&apos;s requisitions</p>
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={() => setIsManualPaused(!isManualPaused)}
                className={`flex items-center space-x-1.5 px-2.5 py-1 rounded-lg text-xs font-medium transition-colors cursor-pointer border ${
                  isManualPaused
                    ? 'bg-amber-50 border-amber-200 text-amber-700'
                    : isHovered
                    ? 'bg-amber-50 border-amber-200 text-amber-600'
                    : 'bg-[#F8FAFC] border-amber-200/80 text-[#64748B] hover:text-[#1E293B]'
                }`}
                title={isManualPaused ? 'Resume auto-scroll' : 'Pause auto-scroll'}
              >
                {isManualPaused ? (
                  <>
                    <Play className="w-3 h-3 text-amber-600" />
                    <span>Resume</span>
                  </>
                ) : (
                  <>
                    <Pause className="w-3 h-3 text-amber-600" />
                    <span>{isHovered ? 'Hovered' : 'Scrolling'}</span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => onNavigateToJobs('today')}
                className="text-xs font-semibold text-amber-600 hover:underline flex items-center space-x-1 cursor-pointer ml-1"
              >
                <span>View All ({metrics?.jobsToday ?? recentJobs.length})</span>
                <ArrowRight className="w-3 h-3" />
              </button>
            </div>
          </div>

          <div
            ref={scrollRef}
            onScroll={handleContainerScroll}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            onTouchStart={() => setIsHovered(true)}
            onTouchEnd={() => setTimeout(() => setIsHovered(false), 2000)}
            className="flex-1 overflow-y-auto divide-y divide-amber-100/60 select-none"
          >
            {loadingJobs ? (
              <div className="p-12 text-center text-xs text-[#64748B] font-mono">
                Loading today&apos;s requisitions…
              </div>
            ) : recentJobs.length === 0 ? (
              <div className="p-12 text-center text-xs text-[#64748B]">
                <Clock className="w-6 h-6 text-[#94A3B8] mx-auto mb-2 opacity-50" />
                No fresh requisitions detected in the last 24 hours yet.
                <p className="text-[11px] text-[#94A3B8] mt-1">
                  Trigger a Radar sweep or upload a TAM CSV to start capturing signals.
                </p>
              </div>
            ) : (
              displayJobs.map((job, idx) => (
                <div
                  key={`${job.id}-${idx}`}
                  onClick={() => onOpenJobDetails(job)}
                  className="p-3.5 bg-white hover:bg-[#F8FAFC] transition-colors flex items-start justify-between gap-3 cursor-pointer group/job"
                >
                  <div className="flex items-start space-x-3 min-w-0">
                    <CompanyLogo
                      logoUrl={job.company_logo}
                      domain={job.company_domain}
                      name={job.company_name}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <h4 className="text-xs font-bold text-[#1E293B] truncate group-hover/job:text-amber-600 transition-colors">
                        {job.title}
                      </h4>
                      <p className="text-[11px] font-medium text-[#475569] truncate mt-0.5">{job.company_name}</p>
                      {job.location && (
                        <div className="flex items-center gap-1 mt-1 text-[10px] text-[#64748B] truncate max-w-[240px]">
                          <MapPin className="w-3 h-3 text-[#94A3B8] shrink-0" />
                          <span className="truncate">{job.location}</span>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col items-end shrink-0 space-y-1">
                    <span className="text-[10px] font-mono font-medium px-2 py-0.5 rounded-full bg-amber-50/80 text-amber-700 border border-amber-200/60">
                      {formatRelativeTime(job.posted_date, job.posted_date_relative)}
                    </span>
                    {job.job_url && (
                      <a
                        href={job.job_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        onClick={(e) => e.stopPropagation()}
                        className="text-[10px] text-[#64748B] hover:text-amber-600 flex items-center gap-0.5"
                      >
                        <span>LinkedIn</span>
                        <ExternalLink className="w-2.5 h-2.5" />
                      </a>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Monitored Scope Footer Banner */}
      <div className="bg-white p-4 rounded-2xl border border-amber-200/80 shadow-xs flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
        <div className="flex items-center space-x-3 text-[#64748B]">
          <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
          <span>Career portals are monitored continuously across your target accounts.</span>
        </div>
        <div className="flex items-center space-x-2">
          <span className="text-[#64748B]">Monitored Scope:</span>
          <span
            className="font-mono text-[#1E293B] font-semibold"
            title={`${activeCount.toLocaleString()} accounts`}
          >
            {formatCompactNumber(activeCount)} accounts
          </span>
        </div>
      </div>
    </div>
  );
};
