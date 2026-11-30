import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Briefcase,
  Building2,
  Check,
  Clock,
  Edit3,
  ExternalLink,
  MapPin,
  Pause,
  Play,
  ShieldCheck,
  Users,
  X,
  Zap
} from 'lucide-react';
import { toast } from 'sonner';
import {
  fetchJobsList,
  fetchTopHiringAccountsList,
  getMonitoredPeopleCount,
  updateMonitoredPeopleCount
} from '@/services/dataService';
import type { MasterCompany, MasterJob, RadarBucket, RadarMetrics } from '@shared/types';
import { formatCompactNumber, formatRelativeTime } from '@shared/dateUtils';
import { CompanyLogo } from './CompanyLogo';

interface OverviewDashboardProps {
  metrics: RadarMetrics | null;
  loading: boolean;
  selectedClientId: string | null;
  onNavigateToJobs: (bucket?: RadarBucket, companySearch?: string) => void;
  onNavigateToCompanies: () => void;
  onNavigateToTopHiring: () => void;
  onOpenJobDetails: (job: MasterJob) => void;
  isSuperAdmin: boolean;
}

export const OverviewDashboard: React.FC<OverviewDashboardProps> = ({
  metrics,
  loading,
  selectedClientId,
  onNavigateToJobs,
  onNavigateToCompanies,
  onNavigateToTopHiring,
  onOpenJobDetails,
  isSuperAdmin
}) => {
  const [topCompanies, setTopCompanies] = useState<MasterCompany[]>([]);
  const [recentJobs, setRecentJobs] = useState<MasterJob[]>([]);
  const [loadingTop, setLoadingTop] = useState(false);
  const [loadingJobs, setLoadingJobs] = useState(false);

  const [isPaused, setIsPaused] = useState(false);
  const [isHovered, setIsHovered] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);

  const [monitoredPeople, setMonitoredPeople] = useState({ count: 0, companyCount: 0 });
  const [editingScope, setEditingScope] = useState(false);
  const [editPeopleVal, setEditPeopleVal] = useState(0);
  const [editCompanyVal, setEditCompanyVal] = useState(0);

  useEffect(() => {
    setLoadingTop(true);
    fetchTopHiringAccountsList({ clientId: selectedClientId, pageSize: 8 })
      .then((res) => setTopCompanies(res.companies))
      .finally(() => setLoadingTop(false));

    setLoadingJobs(true);
    fetchJobsList({ bucket: 'today', clientId: selectedClientId, pageSize: 40 })
      .then((res) => setRecentJobs(res.jobs))
      .finally(() => setLoadingJobs(false));

    getMonitoredPeopleCount(selectedClientId).then((res) => {
      setMonitoredPeople({ count: res.count, companyCount: res.companyCount });
      setEditPeopleVal(res.count);
      setEditCompanyVal(res.companyCount);
    });
  }, [selectedClientId]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || recentJobs.length < 4 || isPaused || isHovered) return;
    const id = setInterval(() => {
      if (el.scrollTop + el.clientHeight >= el.scrollHeight - 2) {
        el.scrollTop = 0;
      } else {
        el.scrollTop += 1;
      }
    }, 50);
    return () => clearInterval(id);
  }, [recentJobs.length, isPaused, isHovered]);

  const handleSaveScope = async () => {
    if (!selectedClientId) return;
    try {
      await updateMonitoredPeopleCount(selectedClientId, editPeopleVal, editCompanyVal);
      setMonitoredPeople({ count: editPeopleVal, companyCount: editCompanyVal });
      setEditingScope(false);
      toast.success('Monitored talent scope updated');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update scope');
    }
  };

  const companiesCount = selectedClientId
    ? metrics?.clientTamCompanies ?? 0
    : metrics?.totalMasterCompanies ?? 0;

  return (
    <div className="space-y-6">
      {/* Top KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <button
          type="button"
          onClick={onNavigateToCompanies}
          className="soft-card p-5 text-left cursor-pointer group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Monitored Companies
            </span>
            <Building2 className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono-nums text-slate-900">
            {loading ? '—' : formatCompactNumber(companiesCount)}
          </div>
          <div className="mt-1 text-xs text-slate-500 flex items-center gap-1 group-hover:text-amber-700">
            <span>{metrics?.activePoolCompanies ?? 0} active in 24/7 pool</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateToJobs('today')}
          className="soft-card p-5 text-left cursor-pointer group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Fresh Drops (&lt;24h)
            </span>
            <Zap className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono-nums text-amber-700">
            {loading ? '—' : formatCompactNumber(metrics?.jobsToday ?? 0)}
          </div>
          <div className="mt-1 text-xs text-slate-500 flex items-center gap-1 group-hover:text-amber-700">
            <span>Speed-to-lead roles posted today</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>

        <button
          type="button"
          onClick={() => onNavigateToJobs('older')}
          className="soft-card p-5 text-left cursor-pointer group"
        >
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Stalled (&gt;30 Days)
            </span>
            <Clock className="w-4 h-4 text-orange-600" />
          </div>
          <div className="mt-2 text-2xl font-bold font-mono-nums text-slate-900">
            {loading ? '—' : formatCompactNumber(metrics?.jobsOlder ?? 0)}
          </div>
          <div className="mt-1 text-xs text-slate-500 flex items-center gap-1 group-hover:text-amber-700">
            <span>Hard-to-fill agency mandates</span>
            <ArrowRight className="w-3 h-3" />
          </div>
        </button>

        <div className="soft-card p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500 uppercase tracking-wider">
              Monitored Talent Scope
            </span>
            <div className="flex items-center gap-1.5">
              {isSuperAdmin && selectedClientId && !editingScope && (
                <button
                  type="button"
                  onClick={() => setEditingScope(true)}
                  className="text-slate-400 hover:text-amber-700 cursor-pointer"
                  title="Edit monitored talent pool metrics"
                >
                  <Edit3 className="w-3.5 h-3.5" />
                </button>
              )}
              <Users className="w-4 h-4 text-amber-600" />
            </div>
          </div>

          {editingScope ? (
            <div className="mt-2 space-y-2">
              <div className="flex gap-1.5">
                <input
                  type="number"
                  value={editPeopleVal}
                  onChange={(e) => setEditPeopleVal(Number(e.target.value))}
                  className="w-full px-2 py-1 text-xs border border-amber-300 rounded-lg"
                  placeholder="People"
                />
                <input
                  type="number"
                  value={editCompanyVal}
                  onChange={(e) => setEditCompanyVal(Number(e.target.value))}
                  className="w-full px-2 py-1 text-xs border border-amber-300 rounded-lg"
                  placeholder="Companies"
                />
              </div>
              <div className="flex gap-1.5 justify-end">
                <button
                  type="button"
                  onClick={() => setEditingScope(false)}
                  className="p-1 rounded bg-slate-100 text-slate-600 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={handleSaveScope}
                  className="p-1 rounded bg-amber-600 text-white cursor-pointer"
                >
                  <Check className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="mt-2 text-2xl font-bold font-mono-nums text-slate-900">
                {formatCompactNumber(monitoredPeople.count || companiesCount * 10)}
              </div>
              <div className="mt-1 text-xs text-slate-500 flex items-center gap-1">
                <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
                <span>{formatCompactNumber(metrics?.totalJobs ?? 0)} total live requisitions</span>
              </div>
            </>
          )}
        </div>
      </div>

      {/* Freshness Horizon Quick Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { bucket: 'today' as RadarBucket, label: 'Today (<24h)', count: metrics?.jobsToday ?? 0 },
          { bucket: 'week' as RadarBucket, label: 'Past Week (7d)', count: metrics?.jobsWeek ?? 0 },
          { bucket: 'month' as RadarBucket, label: 'Past Month (30d)', count: metrics?.jobsMonth ?? 0 },
          { bucket: 'older' as RadarBucket, label: 'Older (>30d)', count: metrics?.jobsOlder ?? 0 }
        ].map((b) => (
          <button
            key={b.bucket}
            type="button"
            onClick={() => onNavigateToJobs(b.bucket)}
            className="bg-white border border-amber-200/80 hover:border-amber-400 rounded-xl px-4 py-3 flex items-center justify-between transition-all cursor-pointer"
          >
            <span className="text-xs font-semibold text-slate-700">{b.label}</span>
            <span className="text-sm font-bold font-mono-nums text-amber-800">{b.count.toLocaleString()}</span>
          </button>
        ))}
      </div>

      {/* Main Split: Live <24h Ticker + Top Hiring Accounts */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="soft-card overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-amber-100 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Briefcase className="w-4 h-4 text-amber-600" />
                Live Hiring Radar (&lt;24h)
              </h3>
              <p className="text-xs text-slate-500">Real-time fresh requisitions across your market</p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setIsPaused(!isPaused)}
                className="p-1.5 rounded-lg border border-amber-200 text-amber-700 hover:bg-amber-50 cursor-pointer"
                title={isPaused ? 'Resume live scroll' : 'Pause live scroll'}
              >
                {isPaused ? <Play className="w-3.5 h-3.5" /> : <Pause className="w-3.5 h-3.5" />}
              </button>
              <button
                type="button"
                onClick={() => onNavigateToJobs('today')}
                className="text-xs font-semibold text-amber-700 hover:text-amber-900 cursor-pointer"
              >
                View all →
              </button>
            </div>
          </div>

          <div
            ref={scrollRef}
            onMouseEnter={() => setIsHovered(true)}
            onMouseLeave={() => setIsHovered(false)}
            className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto"
          >
            {loadingJobs ? (
              <div className="p-8 text-center text-xs text-slate-400">Loading recent jobs…</div>
            ) : recentJobs.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                No &lt;24h roles detected yet. Trigger a Radar sweep or upload a TAM CSV.
              </div>
            ) : (
              recentJobs.map((job) => (
                <div
                  key={job.id}
                  onClick={() => onOpenJobDetails(job)}
                  className="px-5 py-3 hover:bg-amber-50/40 flex items-center justify-between gap-3 cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <CompanyLogo
                      logoUrl={job.company_logo}
                      domain={job.company_domain}
                      name={job.company_name}
                      size="sm"
                    />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate">{job.title}</div>
                      <div className="text-[11px] text-slate-500 flex items-center gap-2 truncate">
                        <span className="font-medium text-slate-700">{job.company_name}</span>
                        <span className="flex items-center gap-0.5 truncate">
                          <MapPin className="w-3 h-3" />
                          {job.location}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-[10px] font-mono text-amber-800 bg-amber-50 border border-amber-200 px-2 py-0.5 rounded-full">
                      {formatRelativeTime(job.posted_date, job.posted_date_relative)}
                    </span>
                    <a
                      href={job.job_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="text-slate-400 hover:text-amber-700"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Top Hiring Accounts */}
        <div className="soft-card overflow-hidden flex flex-col">
          <div className="px-5 py-4 border-b border-amber-100 flex items-center justify-between">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Top Hiring Accounts</h3>
              <p className="text-xs text-slate-500">Companies with the highest volume of active requisitions</p>
            </div>
            <button
              type="button"
              onClick={onNavigateToTopHiring}
              className="text-xs font-semibold text-amber-700 hover:text-amber-900 cursor-pointer"
            >
              Leaderboard →
            </button>
          </div>

          <div className="divide-y divide-slate-100 max-h-[380px] overflow-y-auto">
            {loadingTop ? (
              <div className="p-8 text-center text-xs text-slate-400">Loading accounts…</div>
            ) : topCompanies.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">No active hiring accounts found yet.</div>
            ) : (
              topCompanies.map((comp) => (
                <button
                  key={comp.id}
                  type="button"
                  onClick={() => onNavigateToJobs('all', comp.name)}
                  className="w-full px-5 py-3 hover:bg-amber-50/40 flex items-center justify-between gap-3 text-left cursor-pointer transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <CompanyLogo logoUrl={comp.logo_url} domain={comp.domain} name={comp.name} size="sm" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-slate-900 truncate">{comp.name}</div>
                      <div className="text-[11px] text-slate-500 truncate">
                        {comp.domain || comp.industry || 'Active Account'}
                        {comp.employee_range ? ` · ${comp.employee_range}` : ''}
                      </div>
                    </div>
                  </div>
                  <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 text-xs font-mono font-bold text-amber-900 shrink-0">
                    {comp.job_count || 0} roles
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
