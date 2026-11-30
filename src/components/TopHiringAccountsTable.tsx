import React, { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight, ExternalLink, Search, TrendingUp } from 'lucide-react';
import { fetchTopHiringAccountsList } from '@/services/dataService';
import type { MasterCompany } from '@shared/types';
import { CompanyLogo } from './CompanyLogo';

interface TopHiringAccountsTableProps {
  selectedClientId: string | null;
  onViewCompanyJobs: (companyName: string) => void;
}

export const TopHiringAccountsTable: React.FC<TopHiringAccountsTableProps> = ({
  selectedClientId,
  onViewCompanyJobs
}) => {
  const [companies, setCompanies] = useState<MasterCompany[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const pageSize = 25;

  useEffect(() => {
    setLoading(true);
    fetchTopHiringAccountsList({ clientId: selectedClientId, search, page, pageSize })
      .then((res) => {
        setCompanies(res.companies);
        setTotalCount(res.totalCount);
      })
      .finally(() => setLoading(false));
  }, [selectedClientId, search, page]);

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <TrendingUp className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">Top Hiring Accounts</h2>
            <p className="text-xs text-slate-500">Ranked by active job volume across your monitored market</p>
          </div>
        </div>
        <div className="relative w-full sm:w-72">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Search company, domain, industry…"
            className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
          />
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-amber-200/80 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-amber-50/50 border-b border-amber-100 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                <th className="py-3 px-4">#</th>
                <th className="py-3 px-3">Company</th>
                <th className="py-3 px-3">Industry & Size</th>
                <th className="py-3 px-3">Active Roles</th>
                <th className="py-3 px-3">Contacts</th>
                <th className="py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    Loading leaderboard…
                  </td>
                </tr>
              ) : companies.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    No active hiring accounts yet.
                  </td>
                </tr>
              ) : (
                companies.map((c, idx) => (
                  <tr key={c.id} className="hover:bg-amber-50/35">
                    <td className="py-3 px-4 font-mono text-slate-400">{(page - 1) * pageSize + idx + 1}</td>
                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2.5">
                        <CompanyLogo logoUrl={c.logo_url} domain={c.domain} name={c.name} size="sm" />
                        <div>
                          <div className="font-semibold text-slate-900">{c.name}</div>
                          <div className="text-[11px] text-slate-400">{c.domain || c.headquarters || '—'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3 px-3 text-slate-600">
                      <div>{c.industry || '—'}</div>
                      <div className="text-[11px] text-slate-400">{c.employee_range || ''}</div>
                    </td>
                    <td className="py-3 px-3">
                      <span className="px-2.5 py-1 rounded-lg bg-amber-50 border border-amber-200 font-mono font-bold text-amber-900">
                        {c.job_count || 0}
                      </span>
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-700">{c.contacts_count || 0}</td>
                    <td className="py-3 px-4 text-right whitespace-nowrap space-x-2">
                      <button
                        type="button"
                        onClick={() => onViewCompanyJobs(c.name)}
                        className="px-3 py-1.5 rounded-lg btn-amber-soft text-[11px] cursor-pointer"
                      >
                        View Roles
                      </button>
                      {c.linkedin_url && (
                        <a
                          href={c.linkedin_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-amber-700 align-middle"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-amber-100 flex items-center justify-between text-xs text-slate-600">
          <span>
            Page {page} of {totalPages} ({totalCount.toLocaleString()} accounts)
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
