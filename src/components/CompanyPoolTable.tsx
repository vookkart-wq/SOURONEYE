import React, { useEffect, useState } from 'react';
import {
  Ban,
  Building2,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Loader2,
  RefreshCw,
  Search,
  Users
} from 'lucide-react';
import { toast } from 'sonner';
import { apiJson } from '@/services/apiClient';
import { fetchCompaniesList } from '@/services/dataService';
import type { MasterCompany } from '@shared/types';
import { CompanyLogo } from './CompanyLogo';

interface CompanyPoolTableProps {
  selectedClientId: string | null;
  isSuperAdmin: boolean;
  onRefreshMetrics?: () => void;
  onOpenCompanyRoster?: (company: MasterCompany) => void;
}

const STATUS_BADGES: Record<string, string> = {
  active_pool: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  pending_enrichment: 'bg-amber-50 text-amber-800 border-amber-200',
  enriching: 'bg-blue-50 text-blue-700 border-blue-200',
  failed: 'bg-red-50 text-red-700 border-red-200',
  blacklisted: 'bg-slate-100 text-slate-600 border-slate-200'
};

export const CompanyPoolTable: React.FC<CompanyPoolTableProps> = ({
  selectedClientId,
  isSuperAdmin,
  onRefreshMetrics,
  onOpenCompanyRoster
}) => {
  const [companies, setCompanies] = useState<MasterCompany[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const pageSize = 25;

  const load = () => {
    setLoading(true);
    fetchCompaniesList({ clientId: selectedClientId, search, statusFilter, page, pageSize })
      .then((res) => {
        setCompanies(res.companies);
        setTotalCount(res.totalCount);
      })
      .catch((err: any) => toast.error(err?.message || 'Failed to load companies'))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, [selectedClientId, search, statusFilter, page]);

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

  const handleToggleBlacklist = async (comp: MasterCompany) => {
    const nextStatus = comp.status === 'blacklisted' ? 'active_pool' : 'blacklisted';
    setBusyId(comp.id);
    try {
      await apiJson(`/api/companies/${comp.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus })
      });
      toast.success(`Marked ${comp.name} as ${nextStatus}`);
      load();
      onRefreshMetrics?.();
    } catch (err: any) {
      toast.error(err?.message || 'Status update failed');
    } finally {
      setBusyId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Building2 className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">Target Account Pool</h2>
            <p className="text-xs text-slate-500">
              {totalCount.toLocaleString()} monitored companies in current scope
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 text-xs rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-amber-500"
          >
            <option value="all">All Statuses</option>
            <option value="active_pool">Active Pool</option>
            <option value="pending_enrichment">Pending Enrichment</option>
            <option value="enriching">Enriching</option>
            <option value="failed">Failed</option>
            <option value="blacklisted">Blacklisted</option>
          </select>

          <div className="relative w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name, domain, industry…"
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-amber-200/80 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-amber-50/50 border-b border-amber-100 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                <th className="py-3 px-4">Company</th>
                <th className="py-3 px-3">LinkedIn CID</th>
                <th className="py-3 px-3">Size / Industry</th>
                <th className="py-3 px-3">Status</th>
                <th className="py-3 px-3">Contacts</th>
                {isSuperAdmin && <th className="py-3 px-4 text-right">Operator</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    Loading companies…
                  </td>
                </tr>
              ) : companies.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    No companies in this view. Upload a TAM CSV to begin monitoring.
                  </td>
                </tr>
              ) : (
                companies.map((c) => (
                  <tr key={c.id} className="hover:bg-amber-50/30">
                    <td className="py-3 px-4">
                      <div className="flex items-center gap-2.5">
                        <CompanyLogo logoUrl={c.logo_url} domain={c.domain} name={c.name} size="sm" />
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate max-w-[220px]">{c.name}</div>
                          <div className="text-[11px] text-slate-400 flex items-center gap-1.5">
                            <span>{c.domain || 'No domain'}</span>
                            {c.linkedin_url && (
                              <a
                                href={c.linkedin_url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-amber-700 hover:underline inline-flex items-center"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-[11px] text-slate-600">
                      {c.linkedin_company_id || '—'}
                    </td>
                    <td className="py-3 px-3 text-slate-600">
                      <div>{c.employee_range || (c.linkedin_headcount ? `${c.linkedin_headcount} emp` : '—')}</div>
                      <div className="text-[11px] text-slate-400 truncate max-w-[180px]">{c.industry || ''}</div>
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-md border text-[11px] font-medium ${
                          STATUS_BADGES[c.status] || 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {c.status.replace('_', ' ')}
                      </span>
                      {c.error_message && (
                        <div className="text-[10px] text-red-600 mt-0.5 max-w-[200px] truncate" title={c.error_message}>
                          {c.error_message}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-700">
                      <button
                        type="button"
                        onClick={() => onOpenCompanyRoster?.(c)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-200/80 text-[11px] font-semibold cursor-pointer"
                        title="View full extracted employee roster"
                      >
                        <Users className="w-3 h-3 text-amber-700" />
                        <span>{c.contacts_count ?? 0}</span>
                        <span>Roster</span>
                      </button>
                    </td>
                    {isSuperAdmin && (
                      <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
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
                          Enrich
                        </button>
                        <button
                          type="button"
                          disabled={busyId === c.id}
                          onClick={() => handleToggleBlacklist(c)}
                          className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-red-600 cursor-pointer"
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
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-amber-100 flex items-center justify-between text-xs text-slate-600">
          <span>
            Page {page} of {totalPages}
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage(page - 1)}
              className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage(page + 1)}
              className="p-1.5 rounded-lg border border-slate-200 disabled:opacity-40 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
