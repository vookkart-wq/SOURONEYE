import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  Search,
  Users
} from 'lucide-react';
import { toast } from 'sonner';
import type { Person } from '@shared/types';
import { fetchPeopleList, verifyPersonEmail } from '@/services/dataService';
import { copyToClipboard } from '@/lib/clipboard';

interface PeopleDirectoryTableProps {
  selectedClientId: string | null;
  initialDomains: string[];
  onOpenDossier: (person: Person) => void;
  onPipelineUpdated: () => void;
}

export const PeopleDirectoryTable: React.FC<PeopleDirectoryTableProps> = ({
  selectedClientId,
  initialDomains,
  onOpenDossier,
  onPipelineUpdated
}) => {
  const [people, setPeople] = useState<Person[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [domainInput, setDomainInput] = useState(initialDomains.join(', '));
  const [companySize, setCompanySize] = useState('all');
  const [country, setCountry] = useState('all');
  const [standardizedRole, setStandardizedRole] = useState('all');
  const [search, setSearch] = useState('');
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const pageSize = 25;

  useEffect(() => {
    if (initialDomains.length > 0) {
      setDomainInput(initialDomains.join(', '));
      setPage(1);
    }
  }, [initialDomains]);

  useEffect(() => {
    const domains = domainInput
      .split(/[\n,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    setLoading(true);
    fetchPeopleList({
      clientId: selectedClientId,
      domains,
      companySize,
      country,
      standardizedRole,
      search,
      page,
      pageSize
    })
      .then((res) => {
        setPeople(res.people);
        setTotalCount(res.totalCount);
      })
      .catch((err: any) => toast.error(err?.message || 'Failed to load people'))
      .finally(() => setLoading(false));
  }, [selectedClientId, domainInput, companySize, country, standardizedRole, search, page]);

  const handleFindEmail = async (person: Person) => {
    setVerifyingId(person.id);
    try {
      const res = await verifyPersonEmail(person.id, selectedClientId, {
        allowSafeCatchAll: true,
        unlockToPipeline: Boolean(selectedClientId)
      });
      if (res.verifiedEmail) {
        setPeople((prev) =>
          prev.map((p) =>
            p.id === person.id ? { ...p, work_email: res.verifiedEmail, email_status: res.emailStatus } : p
          )
        );
        toast.success(`Verified: ${res.verifiedEmail}`);
        onPipelineUpdated();
      } else {
        toast.info(`Email status: ${res.emailStatus}`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Verification failed');
    } finally {
      setVerifyingId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="w-5 h-5 text-amber-600" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">Decision Makers Directory</h2>
              <p className="text-xs text-slate-500">
                {totalCount.toLocaleString()} contacts across monitored accounts
              </p>
            </div>
          </div>

          <div className="relative w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name, title, email…"
              className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-4 gap-2.5 text-xs">
          <input
            type="text"
            value={domainInput}
            onChange={(e) => {
              setDomainInput(e.target.value);
              setPage(1);
            }}
            placeholder="Bulk domains (comma-separated, e.g. acme.com, stripe.com)"
            className="px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
          />

          <select
            value={companySize}
            onChange={(e) => {
              setCompanySize(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-amber-500"
          >
            <option value="all">All Company Sizes</option>
            <option value="1-10 employees">1-10 employees</option>
            <option value="11-50 employees">11-50 employees</option>
            <option value="51-200 employees">51-200 employees</option>
            <option value="201-500 employees">201-500 employees</option>
            <option value="501-1000 employees">501-1000 employees</option>
            <option value="1001-5000 employees">1001-5000 employees</option>
          </select>

          <select
            value={country}
            onChange={(e) => {
              setCountry(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-amber-500"
          >
            <option value="all">All Countries</option>
            <option value="US">United States</option>
            <option value="United Kingdom">United Kingdom</option>
            <option value="Canada">Canada</option>
            <option value="Germany">Germany</option>
            <option value="India">India</option>
          </select>

          <select
            value={standardizedRole}
            onChange={(e) => {
              setStandardizedRole(e.target.value);
              setPage(1);
            }}
            className="px-3 py-2 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-amber-500"
          >
            <option value="all">All Leadership Roles</option>
            <option value="CEO">C-Suite / CEO / CTO</option>
            <option value="Engineering">Engineering Leadership</option>
            <option value="Sales">Sales &amp; GTM Leadership</option>
            <option value="Product">Product Leadership</option>
            <option value="People">HR &amp; Talent Acquisition</option>
            <option value="Operations">Operations &amp; Finance</option>
          </select>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-amber-200/80 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-amber-50/50 border-b border-amber-100 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                <th className="py-3 px-4">Decision Maker</th>
                <th className="py-3 px-3">Company</th>
                <th className="py-3 px-3">Role</th>
                <th className="py-3 px-3">Location</th>
                <th className="py-3 px-4 text-right">Email &amp; LinkedIn</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-xs">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    Loading decision makers…
                  </td>
                </tr>
              ) : people.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-slate-400">
                    No contacts matched your filters.
                  </td>
                </tr>
              ) : (
                people.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => onOpenDossier(p)}
                    className="hover:bg-amber-50/35 cursor-pointer"
                  >
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{p.full_name}</div>
                      {p.standardized_title && (
                        <div className="text-[11px] text-amber-700">{p.standardized_title}</div>
                      )}
                    </td>
                    <td className="py-3 px-3">
                      <div className="font-medium text-slate-800">{p.company_name || '—'}</div>
                      <div className="text-[11px] text-slate-400">{p.company_domain || ''}</div>
                    </td>
                    <td className="py-3 px-3 text-slate-700 max-w-[260px] truncate">{p.title}</td>
                    <td className="py-3 px-3 text-slate-500">{p.location || '—'}</td>
                    <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-2">
                        {p.work_email ? (
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await copyToClipboard(p.work_email!);
                              if (ok) toast.success('Copied email');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono text-[11px] inline-flex items-center gap-1 cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            {p.work_email}
                            <Copy className="w-3 h-3" />
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={verifyingId === p.id}
                            onClick={() => handleFindEmail(p)}
                            className="px-2.5 py-1.5 rounded-lg btn-amber-soft text-[11px] inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          >
                            {verifyingId === p.id ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Mail className="w-3 h-3" />
                            )}
                            Find Email
                          </button>
                        )}
                        {p.linkedin_url && (
                          <a
                            href={p.linkedin_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-amber-700"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="px-4 py-3 border-t border-amber-100 flex items-center justify-between text-xs text-slate-600">
          <span>
            Page {page} of {totalPages} ({totalCount.toLocaleString()} contacts)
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
