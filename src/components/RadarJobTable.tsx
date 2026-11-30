import React, { useState } from 'react';
import {
  Briefcase,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  Loader2,
  MapPin,
  Search,
  Sparkles,
  Users
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  JobFacetCounts,
  JobFilterState,
  MasterJob,
  RadarBucket,
  RadarBucketCounts
} from '@shared/types';
import { fetchAllMatchingJobIds, queueJobsExport } from '@/services/dataService';
import { formatRelativeTime } from '@shared/dateUtils';
import { CompanyLogo } from './CompanyLogo';
import { JobFilterSidebar } from './JobFilterSidebar';

interface RadarJobTableProps {
  jobs: MasterJob[];
  totalCount: number;
  loading: boolean;
  bucket: RadarBucket;
  bucketCounts: RadarBucketCounts;
  onSelectBucket: (bucket: RadarBucket) => void;
  search: string;
  onSearchChange: (q: string) => void;
  page: number;
  pageSize: number;
  onPageChange: (p: number) => void;
  filters: JobFilterState;
  facets: JobFacetCounts;
  onFiltersChange: (next: JobFilterState) => void;
  onResetFilters: () => void;
  selectedClientId: string | null;
  isSuperAdmin: boolean;
  onOpenJobDetails: (job: MasterJob) => void;
  onOpenHiringTeam: (job: MasterJob) => void;
  onOpenOutreach: (jobId: string) => void;
  onFindPeopleDomains: (domains: string[]) => void;
  onExportQueued: () => void;
}

const BUCKETS: Array<{ id: RadarBucket; label: string }> = [
  { id: 'today', label: '< 24 Hours' },
  { id: 'week', label: '1 Week' },
  { id: 'month', label: '30 Days' },
  { id: 'older', label: '> 30 Days' },
  { id: 'all', label: 'All Live' }
];

export const RadarJobTable: React.FC<RadarJobTableProps> = ({
  jobs,
  totalCount,
  loading,
  bucket,
  bucketCounts,
  onSelectBucket,
  search,
  onSearchChange,
  page,
  pageSize,
  onPageChange,
  filters,
  facets,
  onFiltersChange,
  onResetFilters,
  selectedClientId,
  isSuperAdmin,
  onOpenJobDetails,
  onOpenHiringTeam,
  onOpenOutreach,
  onFindPeopleDomains,
  onExportQueued
}) => {
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectingAllMatching, setSelectingAllMatching] = useState(false);
  const [exporting, setExporting] = useState(false);

  const toggleRow = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleVisiblePage = () => {
    const visibleIds = jobs.map((j) => j.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allSelected) visibleIds.forEach((id) => next.delete(id));
      else visibleIds.forEach((id) => next.add(id));
      return next;
    });
  };

  const handleSelectAllMatching = async () => {
    setSelectingAllMatching(true);
    try {
      const ids = await fetchAllMatchingJobIds({
        bucket,
        clientId: selectedClientId,
        search,
        filters
      });
      setSelectedIds(new Set(ids));
      toast.success(`Selected ${ids.length} matching jobs`);
    } finally {
      setSelectingAllMatching(false);
    }
  };

  const handleFindPeople = () => {
    const domains = Array.from(
      new Set(
        jobs
          .filter((j) => selectedIds.has(j.id) && j.company_domain)
          .map((j) => j.company_domain as string)
      )
    );
    if (domains.length === 0) {
      toast.error('Selected jobs do not have company domains mapped yet.');
      return;
    }
    onFindPeopleDomains(domains);
  };

  const handleExportCsv = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    setExporting(true);
    try {
      await queueJobsExport(
        ids,
        `SouronEye Jobs (${bucket}) ${new Date().toISOString().slice(0, 10)}`,
        selectedClientId
      );
      toast.success('CSV export queued! Check Downloads tab.');
      setSelectedIds(new Set());
      onExportQueued();
    } catch (err: any) {
      toast.error(err?.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const allPageSelected = jobs.length > 0 && jobs.every((j) => selectedIds.has(j.id));

  return (
    <div className="flex flex-col lg:flex-row gap-5">
      <JobFilterSidebar
        filters={filters}
        facets={facets}
        onChange={onFiltersChange}
        onReset={onResetFilters}
      />

      <div className="flex-1 min-w-0 space-y-4">
        {/* Bucket Tabs & Search */}
        <div className="bg-white rounded-2xl border border-amber-200/80 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-1.5">
              {BUCKETS.map((b) => {
                const active = bucket === b.id;
                const count = bucketCounts[b.id] ?? 0;
                return (
                  <button
                    key={b.id}
                    type="button"
                    onClick={() => onSelectBucket(b.id)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-2 transition-all cursor-pointer ${
                      active
                        ? 'btn-amber-primary'
                        : 'bg-amber-50/70 text-slate-700 border border-amber-200/70 hover:bg-amber-100/70'
                    }`}
                  >
                    <span>{b.label}</span>
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono ${
                        active ? 'bg-white/20 text-white' : 'bg-white text-amber-800'
                      }`}
                    >
                      {count.toLocaleString()}
                    </span>
                  </button>
                );
              })}
            </div>

            <div className="relative w-full sm:w-72">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search title, company, location…"
                className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          {/* Selection Action Bar */}
          {selectedIds.size > 0 && (
            <div className="px-4 py-2.5 rounded-xl bg-amber-50 border border-amber-300 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3 text-xs font-semibold text-amber-950">
                <span>{selectedIds.size.toLocaleString()} jobs selected</span>
                {totalCount > jobs.length && selectedIds.size < totalCount && (
                  <button
                    type="button"
                    onClick={handleSelectAllMatching}
                    disabled={selectingAllMatching}
                    className="text-amber-700 underline cursor-pointer"
                  >
                    {selectingAllMatching ? 'Selecting…' : `Select all ${totalCount.toLocaleString()} matching`}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setSelectedIds(new Set())}
                  className="text-slate-500 hover:text-slate-800 cursor-pointer"
                >
                  Clear
                </button>
              </div>
              <div className="flex items-center gap-2">
                {isSuperAdmin && (
                  <button
                    type="button"
                    onClick={handleFindPeople}
                    className="px-3 py-1.5 rounded-lg btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Users className="w-3.5 h-3.5" />
                    Find People
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportCsv}
                  disabled={exporting}
                  className="px-3 py-1.5 rounded-lg btn-amber-primary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {exporting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  Export CSV
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Data Table */}
        <div className="bg-white rounded-2xl border border-amber-200/80 overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-amber-50/50 border-b border-amber-100 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                  <th className="py-3 px-4 w-10">
                    <input
                      type="checkbox"
                      checked={allPageSelected}
                      onChange={toggleVisiblePage}
                      className="rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                    />
                  </th>
                  <th className="py-3 px-3">Company</th>
                  <th className="py-3 px-3">Role</th>
                  <th className="py-3 px-3">Location & Type</th>
                  <th className="py-3 px-3">Signals</th>
                  <th className="py-3 px-3">Posted</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {loading ? (
                  Array.from({ length: 6 }).map((_, idx) => (
                    <tr key={idx} className="animate-pulse">
                      <td colSpan={7} className="py-4 px-4">
                        <div className="h-5 bg-slate-100 rounded w-full" />
                      </td>
                    </tr>
                  ))
                ) : jobs.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-16 text-center space-y-3">
                      <Briefcase className="w-8 h-8 text-amber-400 mx-auto" />
                      <div className="text-sm font-semibold text-slate-700">
                        No requisitions match your active filters in this time window.
                      </div>
                      <button
                        type="button"
                        onClick={onResetFilters}
                        className="px-3.5 py-1.5 rounded-lg btn-amber-soft text-xs cursor-pointer"
                      >
                        Clear all filters
                      </button>
                    </td>
                  </tr>
                ) : (
                  jobs.map((job) => (
                    <tr
                      key={job.id}
                      className="hover:bg-amber-50/35 transition-colors cursor-pointer"
                      onClick={() => onOpenJobDetails(job)}
                    >
                      <td className="py-3 px-4" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedIds.has(job.id)}
                          onChange={() => toggleRow(job.id)}
                          className="rounded border-amber-300 text-amber-600 focus:ring-amber-500"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center gap-2.5 min-w-[160px]">
                          <CompanyLogo
                            logoUrl={job.company_logo}
                            domain={job.company_domain}
                            name={job.company_name}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate max-w-[170px]">
                              {job.company_name}
                            </div>
                            {job.company_domain && (
                              <div className="text-[11px] text-slate-400 truncate">{job.company_domain}</div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-slate-900 hover:text-amber-700 max-w-[260px]">
                          {job.title}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="text-slate-700 flex items-center gap-1 max-w-[180px] truncate">
                          <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                          <span className="truncate">{job.location}</span>
                        </div>
                        {job.workplace_type && (
                          <span className="inline-block mt-1 px-2 py-0.5 rounded bg-slate-100 text-[10px] font-medium text-slate-700">
                            {job.workplace_type}
                          </span>
                        )}
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-wrap gap-1 max-w-[180px]">
                          {job.department && (
                            <span className="px-2 py-0.5 rounded bg-amber-50 text-amber-900 border border-amber-200/70 text-[10px]">
                              {job.department}
                            </span>
                          )}
                          {job.seniority_level && (
                            <span className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px]">
                              {job.seniority_level}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap font-mono text-[11px] text-slate-600">
                        {formatRelativeTime(job.posted_date, job.posted_date_relative)}
                      </td>
                      <td
                        className="py-3 px-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenHiringTeam(job)}
                            className="px-2.5 py-1.5 rounded-lg btn-amber-soft text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Users className="w-3 h-3" />
                            Hiring Team
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenOutreach(job.id)}
                            className="px-2 py-1.5 rounded-lg border border-slate-200 hover:border-amber-300 text-slate-700 hover:text-amber-800 text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <Sparkles className="w-3 h-3" />
                            Pitch
                          </button>
                          <a
                            href={job.job_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-amber-700"
                            title="View on LinkedIn"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="px-4 py-3 border-t border-amber-100 flex items-center justify-between text-xs text-slate-600">
            <span>
              Showing page <strong className="font-mono">{page}</strong> of{' '}
              <strong className="font-mono">{totalPages}</strong> ({totalCount.toLocaleString()} roles)
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => onPageChange(page - 1)}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-amber-50 cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => onPageChange(page + 1)}
                className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 hover:bg-amber-50 cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
