import React, { useCallback, useEffect, useState } from 'react';
import {
  Briefcase,
  Calendar,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  ExternalLink,
  FileText,
  Filter,
  FolderOpen,
  Loader2,
  MapPin,
  RefreshCw,
  Search,
  Users,
  X,
  Zap
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  JobFacetCounts,
  JobFilterState,
  MasterJob,
  RadarBucket,
  RadarBucketCounts
} from '@shared/types';
import {
  fetchAllMatchingJobIds,
  fetchExportsList,
  queueJobsExport
} from '@/services/dataService';
import { apiFetch } from '@/services/apiClient';
import { supabase } from '@/lib/supabase';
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
  onPageSizeChange?: (size: number) => void;
  filters: JobFilterState;
  facets: JobFacetCounts;
  onFiltersChange: (next: JobFilterState) => void;
  onResetFilters: () => void;
  selectedClientId: string | null;
  isSuperAdmin: boolean;
  onOpenJobDetails: (job: MasterJob) => void;
  onOpenHiringTeam?: (job: MasterJob) => void;
  onFindPeopleDomains: (domains: string[]) => void;
  onExportQueued: () => void;
  selectedIds?: Set<string>;
  onSelectionChange?: (ids: Set<string>) => void;
  onOpenExports?: () => void;
  exportsCount?: number;
}

const BUCKETS: Array<{ id: RadarBucket; label: string; icon: React.ComponentType<{ className?: string }> }> = [
  { id: 'today', label: '< 24 Hours', icon: Zap },
  { id: 'week', label: 'Past Week', icon: Calendar },
  { id: 'month', label: 'Past Month', icon: Calendar },
  { id: 'older', label: 'Stalled (>30d)', icon: Clock },
  { id: 'all', label: 'All Requisitions', icon: FolderOpen }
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
  onPageSizeChange,
  filters,
  facets,
  onFiltersChange,
  onResetFilters,
  selectedClientId,
  isSuperAdmin,
  onOpenJobDetails,
  onOpenHiringTeam,
  onFindPeopleDomains,
  onExportQueued,
  selectedIds: controlledSelectedIds,
  onSelectionChange,
  onOpenExports,
  exportsCount
}) => {
  const [localSelectedIds, setLocalSelectedIds] = useState<Set<string>>(new Set());
  const selectedIds = controlledSelectedIds ?? localSelectedIds;
  const updateSelectedIds = useCallback(
    (updater: Set<string> | ((prev: Set<string>) => Set<string>)) => {
      const next = typeof updater === 'function' ? updater(selectedIds) : updater;
      if (onSelectionChange) {
        onSelectionChange(next);
      } else {
        setLocalSelectedIds(next);
      }
    },
    [onSelectionChange, selectedIds]
  );

  const [selectingAllMatching, setSelectingAllMatching] = useState(false);
  const [resolvingDomains, setResolvingDomains] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [isMobileFilterOpen, setIsMobileFilterOpen] = useState(false);
  const [exportsList, setExportsList] = useState<any[]>([]);
  const [exportsOpen, setExportsOpen] = useState(false);
  const [downloadingExportId, setDownloadingExportId] = useState<string | null>(null);

  const loadExports = useCallback(() => {
    fetchExportsList(selectedClientId)
      .then((res) => setExportsList(res.exports || []))
      .catch(() => {});
  }, [selectedClientId]);

  useEffect(() => {
    loadExports();
  }, [loadExports]);

  useEffect(() => {
    const hasProcessing = exportsList.some((e) => e.status === 'processing');
    if (!exportsOpen && !hasProcessing) return;
    const id = setInterval(loadExports, 5000);
    return () => clearInterval(id);
  }, [exportsOpen, exportsList, loadExports]);

  const toggleRow = (id: string) => {
    updateSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleVisiblePage = () => {
    const visibleIds = jobs.map((j) => j.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    updateSelectedIds((prev) => {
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
      updateSelectedIds(new Set(ids));
      toast.success(`Selected ${ids.length.toLocaleString()} matching jobs`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to select all matching jobs');
    } finally {
      setSelectingAllMatching(false);
    }
  };

  const handleFindPeople = async () => {
    const domainSet = new Set<string>();
    const visibleById = new Map<string, MasterJob>(jobs.map((j) => [j.id, j]));
    const missingIds: string[] = [];

    for (const id of selectedIds) {
      const hit = visibleById.get(id);
      if (hit) {
        if (hit.company_domain) domainSet.add(hit.company_domain);
      } else {
        missingIds.push(id);
      }
    }

    if (missingIds.length > 0) {
      setResolvingDomains(true);
      try {
        const CHUNK = 200;
        for (let i = 0; i < missingIds.length; i += CHUNK) {
          const slice = missingIds.slice(i, i + CHUNK);
          const { data } = await supabase
            .from('master_jobs')
            .select('id, master_companies(domain)')
            .in('id', slice);
          for (const row of data || []) {
            const dom = (row as any).master_companies?.domain;
            if (dom) domainSet.add(String(dom));
          }
        }
      } catch {
        // Fallback to any domains collected from visible rows
      } finally {
        setResolvingDomains(false);
      }
    }

    const domains = Array.from(domainSet);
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
      toast.success('CSV export queued! Check Exports or Downloads tab.');
      updateSelectedIds(new Set());
      loadExports();
      onExportQueued();
    } catch (err: any) {
      toast.error(err?.message || 'Export failed');
    } finally {
      setExporting(false);
    }
  };

  const handleQuickDownload = async (item: any) => {
    setDownloadingExportId(item.id);
    try {
      const res = await apiFetch(`/api/exports/${item.id}/download`);
      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(errText || `Download failed (${res.status})`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeName = String(item.name || 'export').replace(/[^a-zA-Z0-9._-]+/g, '_') + '.csv';
      a.download = safeName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${safeName}`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to download CSV');
    } finally {
      setDownloadingExportId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const allPageSelected = jobs.length > 0 && jobs.every((j) => selectedIds.has(j.id));
  const effectiveExportsCount = exportsList.length > 0 ? exportsList.length : exportsCount ?? 0;

  const activeFilterDot =
    filters.workplaceTypes.length +
      filters.seniorityLevels.length +
      filters.employmentTypes.length +
      filters.departments.length +
      filters.countryRegions.length >
      0 || Boolean(filters.locationQuery.trim());

  return (
    <div className="flex flex-col lg:flex-row gap-5 items-start">
      <JobFilterSidebar
        filters={filters}
        facets={facets}
        onChange={onFiltersChange}
        onReset={onResetFilters}
        totalFilteredJobs={totalCount}
        isOpenMobile={isMobileFilterOpen}
        onCloseMobile={() => setIsMobileFilterOpen(false)}
      />

      {/* Main Unified Table Container */}
      <div className="flex-1 min-w-0 w-full bg-white rounded-2xl border border-amber-200/80 shadow-xs overflow-hidden">
        {/* Bucket Segmented Pills, Search Bar & Quick Exports Popover */}
        <div className="p-4 border-b border-amber-200/80 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="apple-segmented overflow-x-auto">
            {BUCKETS.map((b) => {
              const Icon = b.icon;
              const active = bucket === b.id;
              const count = bucketCounts[b.id] ?? 0;
              return (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onSelectBucket(b.id)}
                  className={`flex items-center space-x-1.5 px-3.5 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                    active
                      ? 'bg-[#D97706] text-white shadow-xs'
                      : 'text-[#64748B] hover:text-[#1E293B] hover:bg-slate-200/50'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  <span>{b.label}</span>
                  <span
                    className={`ml-1 px-1.5 py-0.2 text-[10px] font-mono font-bold rounded-full ${
                      active ? 'bg-white/20 text-white' : 'bg-slate-200 text-[#64748B]'
                    }`}
                  >
                    {count.toLocaleString()}
                  </span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-2.5 w-full md:w-auto">
            <button
              type="button"
              onClick={() => setIsMobileFilterOpen(true)}
              className="lg:hidden flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-[#F8FAFC] border border-amber-200/80 text-slate-700 hover:bg-slate-100 cursor-pointer shrink-0 shadow-2xs"
            >
              <Filter className="w-3.5 h-3.5 text-[#D97706]" />
              <span>Filters</span>
              {activeFilterDot && <span className="w-1.5 h-1.5 rounded-full bg-[#D97706]" />}
            </button>

            <div className="relative w-full md:w-72">
              <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-2.5" />
              <input
                type="text"
                value={search}
                onChange={(e) => onSearchChange(e.target.value)}
                placeholder="Search role, company, or location..."
                className="w-full pl-9 pr-8 py-2 text-xs bg-[#F8FAFC] border border-amber-200/80 rounded-xl focus:outline-none focus:border-[#D97706] focus:bg-white transition-all text-[#1E293B] placeholder:text-[#94A3B8] font-medium"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => onSearchChange('')}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-amber-700 hover:bg-amber-100/50 rounded-full transition-colors cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Inline Exports (N) Popover */}
            {(effectiveExportsCount > 0 || exportsList.length > 0) && (
              <div className="relative shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const next = !exportsOpen;
                    setExportsOpen(next);
                    if (next) loadExports();
                  }}
                  className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-amber-200/80 text-slate-700 hover:bg-slate-50 cursor-pointer shadow-2xs"
                  title="View recent exports and downloads"
                >
                  <Download className="w-3.5 h-3.5 text-[#D97706]" />
                  <span>Exports ({effectiveExportsCount})</span>
                  {exportsList.some((e) => e.status === 'processing') && (
                    <span className="w-2 h-2 rounded-full bg-amber-500 animate-ping" />
                  )}
                </button>

                {exportsOpen && (
                  <div className="absolute right-0 mt-2 w-80 bg-white border border-amber-200/80 rounded-2xl shadow-xl z-50 p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between border-b border-amber-100 pb-2">
                      <span className="font-bold text-slate-900">Recent Exports</span>
                      <div className="flex items-center gap-1.5">
                        {onOpenExports && (
                          <button
                            type="button"
                            onClick={() => {
                              setExportsOpen(false);
                              onOpenExports();
                            }}
                            className="text-[11px] font-semibold text-[#D97706] hover:underline cursor-pointer"
                          >
                            View all
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => setExportsOpen(false)}
                          className="text-slate-400 hover:text-slate-600 p-1 cursor-pointer"
                        >
                          <X className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>

                    <div className="max-h-60 overflow-y-auto space-y-2">
                      {exportsList.length === 0 ? (
                        <div className="py-4 text-center text-slate-400">No recent exports found.</div>
                      ) : (
                        exportsList.slice(0, 10).map((item) => {
                          const jobsCount =
                            item.metadata?.jobs_count ?? item.metadata?.jobCount ?? item.row_count ?? 0;
                          const isReady = item.status === 'completed';
                          const isProcessing = item.status === 'processing';
                          return (
                            <div
                              key={item.id}
                              className="p-2.5 rounded-xl bg-slate-50 border border-amber-100 flex items-center justify-between gap-2"
                            >
                              <div className="min-w-0 flex-1">
                                <div className="font-semibold text-slate-800 truncate text-[11px]">
                                  {item.name}
                                </div>
                                <div className="text-[10px] text-slate-500">
                                  {jobsCount} jobs •{' '}
                                  {isReady
                                    ? 'Ready'
                                    : isProcessing
                                    ? 'Enriching in background...'
                                    : 'Failed'}
                                </div>
                              </div>

                              {isReady && (
                                <button
                                  type="button"
                                  disabled={downloadingExportId === item.id}
                                  onClick={() => handleQuickDownload(item)}
                                  className="px-2.5 py-1 rounded-lg bg-[#D97706] text-white text-[11px] font-semibold hover:bg-amber-700 shrink-0 cursor-pointer shadow-2xs disabled:opacity-50 inline-flex items-center gap-1"
                                >
                                  {downloadingExportId === item.id ? (
                                    <Loader2 className="w-3 h-3 animate-spin" />
                                  ) : (
                                    <Download className="w-3 h-3" />
                                  )}
                                  <span>Download</span>
                                </button>
                              )}
                              {isProcessing && (
                                <RefreshCw className="w-3.5 h-3.5 text-amber-600 animate-spin shrink-0" />
                              )}
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Selection Action Bar */}
        {selectedIds.size > 0 && (
          <div className="px-5 py-2.5 bg-[#FFFBEB] border-b border-[#FDE68A] flex flex-wrap items-center justify-between gap-3 text-xs text-[#D97706]">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center space-x-2">
                <CheckCircle2 className="w-4 h-4 text-[#D97706]" />
                <span className="font-semibold">
                  {selectedIds.size.toLocaleString()} requisitions selected
                </span>
              </div>
              {totalCount > jobs.length && selectedIds.size < totalCount && (
                <button
                  type="button"
                  onClick={handleSelectAllMatching}
                  disabled={selectingAllMatching}
                  className="font-bold underline text-[#B45309] hover:text-amber-900 cursor-pointer"
                >
                  {selectingAllMatching
                    ? 'Selecting…'
                    : `Select all ${totalCount.toLocaleString()} matching requisitions`}
                </button>
              )}
              <button
                type="button"
                onClick={() => updateSelectedIds(new Set())}
                className="hover:underline font-semibold text-[#B45309] cursor-pointer"
              >
                Clear selection
              </button>
            </div>
            <div className="flex items-center gap-2">
              {isSuperAdmin && (
                <button
                  type="button"
                  onClick={handleFindPeople}
                  disabled={resolvingDomains}
                  className="px-3 py-1.5 rounded-lg btn-amber-soft text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  {resolvingDomains ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Users className="w-3.5 h-3.5" />
                  )}
                  <span>{resolvingDomains ? 'Mapping Domains…' : 'Find People'}</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleExportCsv}
                disabled={exporting}
                className="px-3.5 py-1.5 rounded-lg bg-[#D97706] hover:bg-amber-700 text-white text-xs font-bold flex items-center gap-1.5 cursor-pointer disabled:opacity-50 shadow-xs"
              >
                {exporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                <span>Export Selected ({selectedIds.size.toLocaleString()})</span>
              </button>
            </div>
          </div>
        )}

        {/* Requisitions Table */}
        <div className="overflow-x-auto min-h-[380px]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-amber-200/80 bg-[#F8FAFC] text-[10px] font-mono uppercase tracking-wider text-[#64748B] font-bold">
                <th className="py-3 pl-4 pr-2 w-10">
                  <input
                    type="checkbox"
                    checked={allPageSelected}
                    onChange={toggleVisiblePage}
                    className="rounded border-amber-300/80 text-[#D97706] focus:ring-[#D97706] cursor-pointer"
                  />
                </th>
                <th className="py-3 px-3">Company</th>
                <th className="py-3 px-3">Requisition Title</th>
                <th className="py-3 px-3">Workplace / Location</th>
                <th className="py-3 px-3">Posted Window</th>
                <th className="py-3 pr-4 pl-3 text-right">Bridge</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100/60 text-xs text-[#1E293B]">
              {loading ? (
                Array.from({ length: 6 }).map((_, idx) => (
                  <tr key={idx} className="animate-pulse">
                    <td colSpan={6} className="py-4 px-4">
                      <div className="h-5 bg-slate-100 rounded w-full" />
                    </td>
                  </tr>
                ))
              ) : jobs.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-16 text-center space-y-3">
                    <Briefcase className="w-8 h-8 text-amber-400 mx-auto" />
                    <div className="text-sm font-semibold text-[#1E293B]">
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
                jobs.map((job) => {
                  const isSelected = selectedIds.has(job.id);
                  return (
                    <tr
                      key={job.id}
                      className={`hover:bg-[#F8FAFC] transition-colors cursor-pointer ${
                        isSelected ? 'bg-[#FFFBEB]/60' : ''
                      }`}
                      onClick={() => onOpenJobDetails(job)}
                    >
                      <td className="py-3 pl-4 pr-2" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleRow(job.id)}
                          className="rounded border-amber-300/80 text-[#D97706] focus:ring-[#D97706] cursor-pointer"
                        />
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex items-center space-x-2.5 min-w-[160px]">
                          <CompanyLogo
                            logoUrl={job.company_logo}
                            domain={job.company_domain}
                            name={job.company_name}
                            size="sm"
                          />
                          <div className="min-w-0">
                            <div className="font-semibold text-[#1E293B] truncate max-w-[170px]">
                              {job.company_name}
                            </div>
                            {job.company_domain && (
                              <div className="text-[10px] text-[#64748B] font-mono truncate">
                                {job.company_domain}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-semibold text-[#1E293B] text-xs leading-snug max-w-[320px]">
                          {job.title}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 mt-1">
                          {job.workplace_type && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200/80">
                              {job.workplace_type}
                            </span>
                          )}
                          {job.seniority_level && job.seniority_level !== 'Not Applicable' && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200/80">
                              {job.seniority_level}
                            </span>
                          )}
                          {job.department && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200/80">
                              {job.department}
                            </span>
                          )}
                          {job.employment_type && job.employment_type !== 'Full-time' && (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-medium bg-slate-100 text-slate-600 border border-slate-200/80">
                              {job.employment_type}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3 px-3">
                        <span className="text-[#64748B] flex items-center space-x-1 text-[11px] truncate max-w-[220px]">
                          <MapPin className="w-3 h-3 text-[#94A3B8] shrink-0" />
                          <span className="truncate">{job.location || 'Worldwide'}</span>
                        </span>
                      </td>
                      <td className="py-3 px-3 whitespace-nowrap">
                        <div className="flex items-center space-x-1.5">
                          <Clock className="w-3.5 h-3.5 text-[#64748B]" />
                          <span className="font-medium text-[#1E293B] text-xs font-mono">
                            {formatRelativeTime(job.posted_date, job.posted_date_relative)}
                          </span>
                        </div>
                      </td>
                      <td
                        className="py-3 pr-4 pl-3 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center justify-end gap-1.5">
                          <button
                            type="button"
                            onClick={() => onOpenJobDetails(job)}
                            className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#D97706] hover:bg-amber-700 rounded-lg transition-all shadow-xs cursor-pointer hover:shadow-sm"
                            title="View full job description & hiring team"
                          >
                            <FileText className="w-3.5 h-3.5" />
                            <span>Find detail</span>
                          </button>
                          {onOpenHiringTeam && (
                            <button
                              type="button"
                              onClick={() => onOpenHiringTeam(job)}
                              className="inline-flex items-center space-x-1 px-2.5 py-1.5 text-xs font-semibold btn-amber-soft rounded-lg transition-all cursor-pointer"
                              title="Open AI Hiring Team & Decision-Makers"
                            >
                              <Users className="w-3.5 h-3.5" />
                              <span className="hidden xl:inline">Hiring Team</span>
                            </button>
                          )}
                          {job.job_url && (
                            <a
                              href={job.job_url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="p-1.5 rounded-lg border border-amber-200/80 text-slate-400 hover:text-[#0A66C2] hover:bg-slate-50 transition-colors"
                              title="Open requisition on LinkedIn"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="p-4 border-t border-amber-200/80 bg-[#F8FAFC] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-[#64748B]">
          <div className="flex items-center space-x-3">
            <span>
              Showing <strong className="text-[#1E293B] font-mono">{jobs.length}</strong> of{' '}
              <strong className="text-[#1E293B] font-mono">{totalCount.toLocaleString()}</strong> requisitions
            </span>
            <div className="flex items-center space-x-1.5">
              <span>Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => onPageSizeChange?.(Number(e.target.value))}
                disabled={!onPageSizeChange}
                className="bg-white border border-amber-200/80 rounded-lg px-2 py-0.5 text-xs text-[#1E293B] focus:outline-none focus:border-[#D97706] disabled:opacity-60"
              >
                <option value={25}>25</option>
                <option value={50}>50</option>
                <option value={100}>100</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => onPageChange(page - 1)}
              className="p-1.5 rounded-lg border border-amber-200/80 bg-white text-[#1E293B] hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono text-[#1E293B] font-bold px-1">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => onPageChange(page + 1)}
              className="p-1.5 rounded-lg border border-amber-200/80 bg-white text-[#1E293B] hover:bg-slate-50 disabled:opacity-40 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
