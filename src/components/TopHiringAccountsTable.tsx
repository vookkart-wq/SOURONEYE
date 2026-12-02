import React, { useEffect, useState } from 'react';
import {
  Briefcase,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  MapPin,
  Search,
  TrendingUp,
  Users,
  X
} from 'lucide-react';
import { fetchTopHiringAccountsList } from '@/services/dataService';
import type { MasterCompany, MasterJob } from '@shared/types';
import { CompanyLogo } from './CompanyLogo';

interface TopHiringAccountContactTarget {
  companyId: string;
  companyName: string;
  domain?: string;
  job?: MasterJob;
}

interface TopHiringAccountsTableProps {
  selectedClientId: string | null;
  onViewCompanyJobs: (companyName: string) => void;
  onOpenContacts?: (account: TopHiringAccountContactTarget) => void;
  viewMode?: 'admin' | 'client';
}

function buildSyntheticCompanyJob(c: MasterCompany): MasterJob {
  return {
    id: `company-${c.id}`,
    company_id: c.id,
    linkedin_job_id: `company-${c.id}`,
    title: 'Company Directory',
    location: c.headquarters || '',
    workplace_type: 'On-site',
    employment_type: 'Full-time',
    seniority_level: 'Not Applicable',
    department: 'All Departments',
    posted_date: c.created_at,
    job_url: c.linkedin_url || '',
    created_at: c.created_at,
    company_name: c.name,
    company_domain: c.domain ?? undefined,
    company_logo: c.logo_url ?? undefined,
    company_employee_range: c.employee_range ?? undefined,
    company_linkedin_headcount: c.linkedin_headcount ?? undefined
  };
}

export const TopHiringAccountsTable: React.FC<TopHiringAccountsTableProps> = ({
  selectedClientId,
  onViewCompanyJobs,
  onOpenContacts,
  viewMode = 'admin'
}) => {
  const [companies, setCompanies] = useState<MasterCompany[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    fetchTopHiringAccountsList({ clientId: selectedClientId, search, page, pageSize })
      .then((res) => {
        setCompanies(res.companies);
        setTotalCount(res.totalCount);
      })
      .finally(() => setLoading(false));
  }, [selectedClientId, search, page, pageSize]);

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  const triggerOpenContacts = (c: MasterCompany) => {
    onOpenContacts?.({
      companyId: c.id,
      companyName: c.name,
      domain: c.domain || undefined,
      job: buildSyntheticCompanyJob(c)
    });
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs overflow-hidden">
        {/* Controls Bar */}
        <div className="p-4 border-b border-amber-200/80 flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <TrendingUp className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Top Hiring Accounts ({totalCount.toLocaleString()})
              </h2>
              <p className="text-xs text-slate-500">
                Ranked by open requisitions across your monitored market
              </p>
            </div>
          </div>

          <div className="relative w-full md:w-80 shrink-0">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Filter by company, domain, industry…"
              className="w-full bg-[#F8FAFC] border border-amber-200/80 rounded-xl pl-9 pr-8 py-2 text-xs text-[#1E293B] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#D97706]/20 focus:border-[#D97706] transition-all"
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
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-amber-200/80 bg-slate-50/70 text-[#64748B] font-semibold uppercase tracking-wider text-[10px]">
                <th className="py-3.5 px-5 w-16 text-center">Rank</th>
                <th className="py-3.5 px-4">Company</th>
                <th className="py-3.5 px-4">Industry &amp; HQ</th>
                <th className="py-3.5 px-4">Company Size</th>
                <th className="py-3.5 px-4 text-center">Open Requisitions</th>
                {viewMode === 'admin' && (
                  <th className="py-3.5 px-4 text-center">Contacts in DB</th>
                )}
                <th className="py-3.5 px-5 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100/60">
              {loading ? (
                <tr>
                  <td colSpan={viewMode === 'admin' ? 7 : 6} className="py-12 text-center text-slate-400">
                    Loading leaderboard…
                  </td>
                </tr>
              ) : companies.length === 0 ? (
                <tr>
                  <td colSpan={viewMode === 'admin' ? 7 : 6} className="py-12 text-center text-slate-400">
                    No active hiring accounts yet.
                  </td>
                </tr>
              ) : (
                companies.map((c, idx) => {
                  const globalRank = (page - 1) * pageSize + idx + 1;
                  return (
                    <tr key={c.id} className="hover:bg-amber-50/35 transition-colors group">
                      <td className="py-3.5 px-5 text-center">
                        <span
                          className={`inline-flex items-center justify-center w-6 h-6 rounded-full font-mono text-xs font-bold ${
                            globalRank === 1
                              ? 'bg-amber-100 text-amber-800 border border-amber-200 shadow-2xs'
                              : globalRank === 2
                              ? 'bg-slate-200 text-slate-800 border border-amber-300/80'
                              : globalRank === 3
                              ? 'bg-amber-50 text-amber-700 border border-amber-200'
                              : 'text-slate-400'
                          }`}
                        >
                          {globalRank}
                        </span>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="flex items-center gap-3">
                          <CompanyLogo logoUrl={c.logo_url} domain={c.domain} name={c.name} size="md" />
                          <div className="min-w-0 max-w-xs">
                            <div className="font-semibold text-slate-900 group-hover:text-amber-700 transition-colors flex items-center gap-1.5">
                              <span className="truncate">{c.name}</span>
                              {c.linkedin_url && (
                                <a
                                  href={c.linkedin_url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-slate-400 hover:text-amber-600 transition-colors shrink-0"
                                  title="Open LinkedIn profile"
                                >
                                  <ExternalLink className="w-3 h-3" />
                                </a>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-400 font-mono truncate">
                              {c.domain || 'domain unavailable'}
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-4">
                        <div className="max-w-xs">
                          <div className="font-medium text-slate-700 truncate">
                            {c.industry || 'Technology'}
                          </div>
                          {c.headquarters && (
                            <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5 truncate">
                              <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
                              <span className="truncate">{c.headquarters}</span>
                            </div>
                          )}
                        </div>
                      </td>

                      <td className="py-3.5 px-4 text-slate-600 font-medium">
                        {c.employee_range
                          ? c.employee_range
                          : c.linkedin_headcount
                          ? `${c.linkedin_headcount.toLocaleString()} employees`
                          : '—'}
                      </td>

                      <td className="py-3.5 px-4 text-center">
                        <button
                          type="button"
                          onClick={() => onViewCompanyJobs(c.name)}
                          className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold font-mono bg-amber-50 text-amber-700 border border-amber-200 hover:bg-amber-100 hover:border-amber-300 transition-all cursor-pointer shadow-2xs"
                          title={`View all ${c.job_count || 0} active jobs at ${c.name}`}
                        >
                          <Briefcase className="w-3.5 h-3.5 text-amber-600" />
                          <span>
                            {c.job_count || 0} Active {(c.job_count || 0) === 1 ? 'Job' : 'Jobs'}
                          </span>
                        </button>
                      </td>

                      {viewMode === 'admin' && (
                        <td className="py-3.5 px-4 text-center">
                          <button
                            type="button"
                            onClick={() => triggerOpenContacts(c)}
                            disabled={!onOpenContacts}
                            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold font-mono bg-slate-100 text-[#1E293B] border border-amber-200/80 hover:bg-[#FFFBEB] hover:text-[#D97706] hover:border-[#FDE68A] transition-all cursor-pointer shadow-2xs disabled:opacity-60 disabled:cursor-default"
                            title={`View ${c.contacts_count || 0} contacts for ${c.name} in database`}
                          >
                            <Users className="w-3.5 h-3.5 text-[#64748B]" />
                            <span>
                              {c.contacts_count || 0}{' '}
                              {(c.contacts_count || 0) === 1 ? 'Contact' : 'Contacts'}
                            </span>
                          </button>
                        </td>
                      )}

                      <td className="py-3.5 px-5 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => onViewCompanyJobs(c.name)}
                            className="px-3 py-1.5 rounded-lg border border-amber-200/80 hover:border-amber-300 hover:bg-amber-50/50 text-slate-700 hover:text-amber-700 font-medium transition-colors inline-flex items-center gap-1.5 cursor-pointer text-xs"
                          >
                            <Briefcase className="w-3.5 h-3.5 text-amber-600" />
                            <span>View Roles</span>
                          </button>

                          {onOpenContacts && (
                            <button
                              type="button"
                              onClick={() => triggerOpenContacts(c)}
                              className="inline-flex items-center space-x-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-[#D97706] hover:bg-amber-700 rounded-lg transition-all shadow-2xs cursor-pointer"
                              title="View company decision-makers & leadership roster"
                            >
                              <Users className="w-3.5 h-3.5 text-white" />
                              <span>Contacts</span>
                            </button>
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

        {/* Footer Pagination + Rows Selector */}
        <div className="px-4 py-3 border-t border-amber-100 bg-[#F8FAFC] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center space-x-3">
            <span>
              Showing <strong className="text-slate-900 font-mono">{companies.length}</strong> of{' '}
              <strong className="text-slate-900 font-mono">{totalCount.toLocaleString()}</strong> accounts
            </span>
            <div className="flex items-center space-x-1.5">
              <span>Rows:</span>
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setPage(1);
                }}
                className="bg-white border border-amber-200/80 rounded-lg px-2 py-0.5 text-xs text-slate-900 focus:outline-none focus:border-[#D97706]"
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
              className="p-1.5 rounded-lg border border-slate-200 bg-white disabled:opacity-40 cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <span className="font-mono text-slate-900 font-bold px-1">
              Page {page} of {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage(page + 1)}
              className="p-1.5 rounded-lg border border-slate-200 bg-white disabled:opacity-40 cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
