import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertCircle,
  Ban,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Hash,
  Loader2,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { apiJson } from '@/services/apiClient';
import { fetchCompaniesList, queuePendingEnrichment } from '@/services/dataService';
import { supabase } from '@/lib/supabase';
import type { MasterCompany } from '@shared/types';
import { CompanyLogo } from './CompanyLogo';

interface CompanyPoolTableProps {
  selectedClientId: string | null;
  isSuperAdmin?: boolean;
  refreshTrigger?: number;
  onRefreshMetrics?: () => void;
  onOpenCompanyRoster?: (company: MasterCompany) => void;
}

export const CompanyPoolTable: React.FC<CompanyPoolTableProps> = ({
  selectedClientId,
  isSuperAdmin = false,
  refreshTrigger = 0,
  onRefreshMetrics,
  onOpenCompanyRoster
}) => {
  const [companies, setCompanies] = useState<MasterCompany[]>([]);
  const [jobCounts, setJobCounts] = useState<Record<string, number>>({});
  const [totalCount, setTotalCount] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [retryingFailed, setRetryingFailed] = useState(false);

  const effectiveStatusFilter = isSuperAdmin ? statusFilter : 'active_pool';

  const load = useCallback(() => {
    setLoading(true);
    fetchCompaniesList({
      clientId: selectedClientId,
      search,
      statusFilter: effectiveStatusFilter,
      page,
      pageSize
    })
      .then(async (res) => {
        setCompanies(res.companies);
        setTotalCount(res.totalCount);

        const ids = res.companies.map((c) => c.id);
        if (ids.length > 0) {
          const countEntries = await Promise.all(
            ids.map(async (companyId) => {
              const { count } = await supabase
                .from('master_jobs')
                .select('id', { count: 'exact', head: true })
                .eq('company_id', companyId)
                .eq('status', 'ACTIVE');
              return [companyId, count || 0] as const;
            })
          );
          const counts: Record<string, number> = {};
          for (const [cid, cnt] of countEntries) counts[cid] = cnt;
          setJobCounts(counts);
        } else {
          setJobCounts({});
        }
      })
      .catch((err: any) => toast.error(err?.message || 'Failed to load companies'))
      .finally(() => setLoading(false));
  }, [selectedClientId, search, effectiveStatusFilter, page, pageSize]);

  useEffect(() => {
    load();
  }, [load, refreshTrigger]);

  const handleEnrich = async (companyId: string) => {
    setBusyId(companyId);
    try {
      const res = await apiJson<{ success: boolean; jobsFound: number; error?: string }>(
        `/api/companies/${companyId}/enrich`,
        { method: 'POST' }
      );
      if (res.success) {
        toast.success(`Company enriched (${res.jobsFound} open jobs found)`);
      } else {
        toast.error(res.error || 'Enrichment failed');
      }
      load();
      onRefreshMetrics?.();
    } catch (err: any) {
      toast.error(err?.message || 'Enrichment error');
    } finally {
      setBusyId(null);
    }
  };

  const handleRetryAllFailed = async () => {
    setRetryingFailed(true);
    try {
      const res = await queuePendingEnrichment({
        clientId: selectedClientId,
        mode: 'failed',
        limit: 'all'
      });
      toast.success(
        `Queued ${res.queued} failed companies for retry${
          res.skippedAlreadyQueued ? ` (${res.skippedAlreadyQueued} already in queue)` : ''
        }`
      );
      load();
      onRefreshMetrics?.();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to queue failed companies');
    } finally {
      setRetryingFailed(false);
    }
  };

  const handleToggleBlacklist = async (comp: MasterCompany) => {
    const nextStatus = comp.status === 'blacklisted' ? 'active_pool' : 'blacklisted';
    setBusyId(comp.id);
    try {
      await apiJson(`/api/companies/${comp.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus })
      });
      toast.success(`Marked ${comp.name} as ${nextStatus.replace('_', ' ')}`);
      load();
      onRefreshMetrics?.();
    } catch (err: any) {
      toast.error(err?.message || 'Status update failed');
    } finally {
      setBusyId(null);
    }
  };

  const renderStatusBadge = (status: string, error?: string | null) => {
    if (!isSuperAdmin) {
      return (
        <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold bg-[#FFFBEB] text-[#D97706] border border-[#FDE68A]">
          <ShieldCheck className="w-3 h-3 text-[#D97706]" />
          <span>Active Target</span>
        </span>
      );
    }

    switch (status) {
      case 'active_pool':
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold font-mono bg-emerald-50 text-emerald-700 border border-emerald-200">
            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
            <span>Active Pool</span>
          </span>
        );
      case 'pending_enrichment':
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold font-mono bg-amber-50 text-amber-800 border border-amber-200">
            <Clock className="w-3 h-3 text-amber-600" />
            <span>Pending Baseline</span>
          </span>
        );
      case 'enriching':
        return (
          <span className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold font-mono bg-blue-50 text-blue-700 border border-blue-200 animate-pulse">
            <RefreshCw className="w-3 h-3 text-blue-600 animate-spin" />
            <span>Syncing...</span>
          </span>
        );
      case 'failed':
        return (
          <span
            className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold font-mono bg-red-50 text-red-700 border border-red-200"
            title={error || 'Failed'}
          >
            <AlertCircle className="w-3 h-3 text-red-600" />
            <span className="truncate max-w-[140px]">Failed</span>
          </span>
        );
      case 'blacklisted':
        return (
          <span
            className="inline-flex items-center space-x-1 px-2.5 py-0.5 rounded-full text-[10px] font-semibold font-mono bg-slate-100 text-slate-600 border border-slate-200"
            title={error || 'Blacklisted (Dead / Deleted 404)'}
          >
            <Ban className="w-3 h-3 text-slate-400" />
            <span className="truncate max-w-[140px]">Blacklisted</span>
          </span>
        );
      default:
        return <span>{status}</span>;
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));
  const colSpan = isSuperAdmin ? 8 : 6;

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs overflow-hidden">
        {/* Controls Bar */}
        <div className="p-4 border-b border-amber-200/80 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            {isSuperAdmin ? (
              <>
                <span className="text-xs font-mono uppercase text-[#64748B] font-bold">Status:</span>
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value);
                    setPage(1);
                  }}
                  className="bg-white border border-amber-200/80 rounded-xl px-3 py-1.5 text-xs text-[#1E293B] font-medium focus:outline-none focus:border-[#D97706]"
                >
                  <option value="all">All Accounts</option>
                  <option value="active_pool">Active Accounts</option>
                  <option value="pending_enrichment">Pending Baseline</option>
                  <option value="enriching">Enriching</option>
                  <option value="failed">Failed</option>
                  <option value="blacklisted">Blacklisted (Inactive)</option>
                </select>

                {statusFilter === 'failed' && (
                  <button
                    type="button"
                    disabled={retryingFailed}
                    onClick={handleRetryAllFailed}
                    className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#FFFBEB] text-[#D97706] hover:bg-[#FEF3C7] border border-[#FDE68A] transition-colors cursor-pointer disabled:opacity-50"
                  >
                    {retryingFailed ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D97706]" />
                    ) : (
                      <RefreshCw className="w-3.5 h-3.5 text-[#D97706]" />
                    )}
                    <span>Retry All Failed</span>
                  </button>
                )}
              </>
            ) : (
              <div className="flex items-center gap-2 text-xs font-semibold text-[#64748B]">
                <Building2 className="w-4 h-4 text-amber-600" />
                <span>Verified Target Accounts ({totalCount.toLocaleString()})</span>
              </div>
            )}
          </div>

          <div className="relative w-full md:w-80">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search account name, domain, industry…"
              className="w-full pl-9 pr-8 py-2 text-xs bg-[#F8FAFC] border border-amber-200/80 rounded-xl focus:outline-none focus:border-[#D97706] focus:bg-white transition-all text-[#1E293B] placeholder:text-[#94A3B8] font-medium"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-amber-700 hover:bg-amber-100/50 rounded-full transition-colors cursor-pointer"
                title="Clear search"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto min-h-[380px]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-amber-200/80 text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748B]">
                <th className="py-3 pl-4 px-3">Account &amp; Domain</th>
                {isSuperAdmin && <th className="py-3 px-3">LinkedIn ID</th>}
                <th className="py-3 px-3">Headcount &amp; Industry</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3">Open Requisitions</th>
                <th className="py-3 px-3">Last Scanned</th>
                <th className="py-3 px-3">Contacts</th>
                {isSuperAdmin && <th className="py-3 pr-4 pl-3 text-right">Operator</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100/60 text-xs text-[#1E293B]">
              {loading ? (
                <tr>
                  <td colSpan={colSpan} className="py-16 text-center text-[#64748B] font-mono">
                    <div className="flex flex-col items-center justify-center space-y-2">
                      <Loader2 className="w-5 h-5 text-[#D97706] animate-spin" />
                      <span>Loading target accounts...</span>
                    </div>
                  </td>
                </tr>
              ) : companies.length === 0 ? (
                <tr>
                  <td colSpan={colSpan} className="py-16 text-center text-[#64748B]">
                    <div className="flex flex-col items-center justify-center space-y-2 max-w-sm mx-auto">
                      <div className="w-12 h-12 rounded-2xl bg-slate-100 border border-amber-200/80 flex items-center justify-center">
                        <Building2 className="w-6 h-6 text-[#D97706]" />
                      </div>
                      <div className="font-semibold text-[#1E293B]">No accounts found</div>
                      <div className="text-[11px] text-[#64748B]">
                        {isSuperAdmin
                          ? 'Upload a TAM CSV to ingest target accounts into this monitoring pool.'
                          : 'No target accounts match your search keywords.'}
                      </div>
                    </div>
                  </td>
                </tr>
              ) : (
                companies.map((c) => {
                  const openJobs = c.job_count ?? jobCounts[c.id] ?? 0;
                  return (
                    <tr key={c.id} className="hover:bg-[#F8FAFC] transition-colors">
                      <td className="py-3 pl-4 px-3">
                        <div className="flex items-center gap-2.5">
                          <CompanyLogo logoUrl={c.logo_url} domain={c.domain} name={c.name} size="sm" />
                          <div className="min-w-0">
                            <div className="font-semibold text-slate-900 truncate max-w-[220px]">{c.name}</div>
                            <div className="text-[11px] text-slate-400 font-mono flex items-center gap-1.5">
                              <span>{c.domain || 'No domain'}</span>
                              {c.linkedin_url && (
                                <a
                                  href={c.linkedin_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-amber-700 hover:text-amber-900 inline-flex items-center"
                                  title="Open LinkedIn company page"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                          </div>
                        </div>
                      </td>

                      {isSuperAdmin && (
                        <td className="py-3 px-3">
                          {c.linkedin_company_id ? (
                            <span className="inline-flex items-center space-x-1 px-2 py-0.5 rounded-md font-mono text-[11px] bg-slate-100 text-[#334155] border border-amber-200/80">
                              <Hash className="w-3 h-3 text-[#64748B]" />
                              <span>{c.linkedin_company_id}</span>
                            </span>
                          ) : (
                            <span className="text-[#94A3B8] text-[11px] font-mono italic">Not extracted</span>
                          )}
                        </td>
                      )}

                      <td className="py-3 px-3 text-slate-600">
                        <div className="font-medium text-[#1E293B]">
                          {c.employee_range || (c.linkedin_headcount ? `${c.linkedin_headcount.toLocaleString()} emp` : '—')}
                        </div>
                        {c.industry && (
                          <div className="text-[11px] text-slate-400 truncate max-w-[180px]">{c.industry}</div>
                        )}
                      </td>

                      <td className="py-3 px-3">
                        {renderStatusBadge(c.status, c.error_message)}
                        {isSuperAdmin && c.error_message && (
                          <div
                            className="text-[10px] text-red-600 mt-0.5 max-w-[180px] truncate"
                            title={c.error_message}
                          >
                            {c.error_message}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <span className="font-semibold font-mono text-[#1E293B]">{openJobs.toLocaleString()}</span>{' '}
                        <span className="text-[#64748B] text-[11px]">roles</span>
                      </td>

                      <td className="py-3 px-3 text-[#64748B] font-mono text-[11px] whitespace-nowrap">
                        {c.last_scanned_at ? new Date(c.last_scanned_at).toLocaleDateString() : 'Never'}
                      </td>

                      <td className="py-3 px-3 font-mono text-slate-700 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onOpenCompanyRoster?.(c)}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200/80 text-[11px] font-semibold cursor-pointer"
                          title="View full extracted employee roster"
                        >
                          <Users className="w-3 h-3 text-amber-700" />
                          <span>{c.contacts_count ?? 0}</span>
                          <span>Contacts</span>
                        </button>
                      </td>

                      {isSuperAdmin && (
                        <td className="py-3 pr-4 pl-3 text-right whitespace-nowrap space-x-1.5">
                          <button
                            type="button"
                            disabled={busyId === c.id}
                            onClick={() => handleEnrich(c.id)}
                            className="px-2.5 py-1.5 rounded-lg btn-amber-soft text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            {busyId === c.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <RefreshCw className="w-3 h-3" />
                            )}
                            <span>Enrich</span>
                          </button>
                          <button
                            type="button"
                            disabled={busyId === c.id}
                            onClick={() => handleToggleBlacklist(c)}
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-red-600 cursor-pointer align-middle"
                            title={c.status === 'blacklisted' ? 'Restore to active pool' : 'Blacklist company'}
                          >
                            {c.status === 'blacklisted' ? (
                              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
                            ) : (
                              <Ban className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Footer */}
        <div className="px-4 py-3 border-t border-amber-200/80 bg-[#F8FAFC] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-[#64748B]">
          <div className="flex items-center space-x-3">
            <span>
              Showing <strong className="text-[#1E293B] font-mono">{companies.length}</strong> of{' '}
              <strong className="text-[#1E293B] font-mono">{totalCount.toLocaleString()}</strong> accounts
            </span>
            <div className="flex items-center space-x-1.5">
              <span>Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="bg-white border border-amber-200/80 rounded-lg px-2 py-0.5 text-xs text-[#1E293B] focus:outline-none focus:border-[#D97706]"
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
              onClick={() => setPage(page - 1)}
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
              onClick={() => setPage(page + 1)}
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
