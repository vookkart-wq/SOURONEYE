import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  MapPin,
  Search,
  Sparkles,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { Person } from '@shared/types';
import {
  enrichSinglePerson,
  fetchPeopleList,
  fetchPeopleMetrics,
  fetchPersonFullDetails,
  verifyPersonEmail
} from '@/services/dataService';
import { copyToClipboard } from '@/lib/clipboard';
import { CompanyLogo } from './CompanyLogo';

interface PeopleDirectoryTableProps {
  selectedClientId: string | null;
  initialDomains: string[];
  onOpenDossier: (person: Person) => void;
  viewMode?: 'admin' | 'client';
  refreshTrigger?: number;
}

const SENIORITY_PILLS = [
  { id: 'all', label: 'All' },
  { id: 'c_suite', label: 'C-Suite' },
  { id: 'vp', label: 'VP & Exec' },
  { id: 'director', label: 'Director' },
  { id: 'head', label: 'Head / Lead' },
  { id: 'manager', label: 'Manager' }
] as const;

function formatDepartment(dept?: string | null): string {
  if (!dept) return 'General';
  let clean = String(dept).trim();
  if (clean.startsWith('[') && clean.endsWith(']')) {
    try {
      const parsed = JSON.parse(clean);
      if (Array.isArray(parsed) && parsed.length > 0) clean = String(parsed[0]);
    } catch {
      clean = clean.replace(/[\[\]"']/g, '');
    }
  }
  return (
    clean
      .replace(/[\[\]"']/g, '')
      .split(/[_\s]+/)
      .filter(Boolean)
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
      .join(' ')
      .replace(/\bAnd\b/g, '&') || 'General'
  );
}

export const PeopleDirectoryTable: React.FC<PeopleDirectoryTableProps> = ({
  selectedClientId,
  initialDomains,
  onOpenDossier,
  viewMode = 'admin',
  refreshTrigger = 0
}) => {
  const [people, setPeople] = useState<Person[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [metrics, setMetrics] = useState({
    totalPeople: 0,
    verifiedEmails: 0,
    leadershipCount: 0,
    engineeringCount: 0
  });
  const [loading, setLoading] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [domainInput, setDomainInput] = useState(initialDomains.join(', '));
  const [companySize, setCompanySize] = useState('all');
  const [country, setCountry] = useState('all');
  const [standardizedRole, setStandardizedRole] = useState('all');
  const [seniority, setSeniority] = useState('all');
  const [search, setSearch] = useState('');
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [enrichingId, setEnrichingId] = useState<string | null>(null);
  const [openingId, setOpeningId] = useState<string | null>(null);

  useEffect(() => {
    if (initialDomains.length > 0) {
      setDomainInput(initialDomains.join(', '));
      setPage(1);
    }
  }, [initialDomains]);

  const loadPeople = useCallback(() => {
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
      seniority,
      viewMode,
      excludeRawData: true,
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
  }, [
    selectedClientId,
    domainInput,
    companySize,
    country,
    standardizedRole,
    seniority,
    viewMode,
    search,
    page,
    pageSize
  ]);

  useEffect(() => {
    loadPeople();
  }, [loadPeople, refreshTrigger]);

  useEffect(() => {
    fetchPeopleMetrics(selectedClientId)
      .then(setMetrics)
      .catch(() => {});
  }, [selectedClientId, refreshTrigger]);

  const handleFindEmail = async (person: Person) => {
    setVerifyingId(person.id);
    try {
      const res = await verifyPersonEmail(person.id, selectedClientId, {
        allowSafeCatchAll: true,
        unlockToPipeline: false
      });
      if (res.verifiedEmail) {
        setPeople((prev) =>
          prev.map((p) =>
            p.id === person.id
              ? { ...p, work_email: res.verifiedEmail, email_status: res.emailStatus }
              : p
          )
        );
        toast.success(`Verified: ${res.verifiedEmail}`);
      } else {
        toast.info(`Email status: ${res.emailStatus}`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Verification failed');
    } finally {
      setVerifyingId(null);
    }
  };

  const handleEnrichPerson = async (person: Person) => {
    setEnrichingId(person.id);
    try {
      const res = await enrichSinglePerson(person.id, selectedClientId, false);
      if (res.person) {
        const updated: Person = { ...person, ...res.person };
        setPeople((prev) => prev.map((p) => (p.id === person.id ? updated : p)));
        if (updated.work_email) {
          toast.success(
            `Unlocked ${updated.work_email}${res.cached ? ' (cached)' : ''}`
          );
        } else {
          toast.success(`Dossier enriched${res.cached ? ' (cached)' : ''}`);
        }
      }
    } catch (err: any) {
      toast.error(err?.message || 'Enrichment failed');
    } finally {
      setEnrichingId(null);
    }
  };

  const handleViewDossier = async (person: Person) => {
    if (person.raw_data) {
      onOpenDossier(person);
      return;
    }
    setOpeningId(person.id);
    try {
      const full = await fetchPersonFullDetails(person.id);
      if (full) {
        const merged: Person = {
          ...full,
          work_email: viewMode === 'client' && selectedClientId ? person.work_email : full.work_email,
          email_status: viewMode === 'client' && selectedClientId ? person.email_status : full.email_status
        };
        setPeople((prev) => prev.map((p) => (p.id === person.id ? merged : p)));
        onOpenDossier(merged);
      } else {
        onOpenDossier(person);
      }
    } finally {
      setOpeningId(null);
    }
  };

  const totalPages = Math.max(1, Math.ceil(totalCount / pageSize));

  return (
    <div className="space-y-4">
      {/* Metrics Summary Strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl border border-amber-200/80 p-3.5 shadow-2xs">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-bold">
            Total Contacts
          </div>
          <div className="text-lg font-bold font-mono text-slate-900 mt-0.5">
            {(metrics.totalPeople || totalCount).toLocaleString()}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-amber-200/80 p-3.5 shadow-2xs">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-bold">
            Verified Emails
          </div>
          <div className="text-lg font-bold font-mono text-emerald-700 mt-0.5">
            {metrics.verifiedEmails.toLocaleString()}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-amber-200/80 p-3.5 shadow-2xs">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-bold">
            Executive &amp; Leadership
          </div>
          <div className="text-lg font-bold font-mono text-amber-700 mt-0.5">
            {metrics.leadershipCount.toLocaleString()}
          </div>
        </div>
        <div className="bg-white rounded-2xl border border-amber-200/80 p-3.5 shadow-2xs">
          <div className="text-[10px] font-mono uppercase tracking-wider text-slate-500 font-bold">
            Engineering Leaders
          </div>
          <div className="text-lg font-bold font-mono text-slate-900 mt-0.5">
            {metrics.engineeringCount.toLocaleString()}
          </div>
        </div>
      </div>

      {/* Filters & Seniority Pills */}
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 space-y-3 shadow-xs">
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

          {/* Seniority Quick-Filter Pills */}
          <div className="apple-segmented overflow-x-auto">
            {SENIORITY_PILLS.map((sen) => {
              const isActive = seniority === sen.id;
              return (
                <button
                  key={sen.id}
                  type="button"
                  onClick={() => {
                    setSeniority(sen.id);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                    isActive
                      ? 'bg-[#D97706] text-white shadow-xs'
                      : 'text-[#64748B] hover:text-[#1E293B] hover:bg-slate-200/50'
                  }`}
                >
                  {sen.label}
                </button>
              );
            })}
          </div>

          <div className="relative w-full md:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Search name, title, email…"
              className="w-full pl-9 pr-8 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
            />
            {search && (
              <button
                type="button"
                onClick={() => {
                  setSearch('');
                  setPage(1);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-amber-700 cursor-pointer"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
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
            <option value="United States">United States</option>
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
            <option value="Chief">C-Suite / Chief / CEO / CTO</option>
            <option value="Engineering">Engineering Leadership</option>
            <option value="Sales">Sales &amp; Revenue Leadership</option>
            <option value="Product">Product Leadership</option>
            <option value="Talent">Talent Acquisition &amp; HR</option>
            <option value="Operations">Operations &amp; Finance</option>
          </select>
        </div>
      </div>

      {/* People Table */}
      <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs overflow-hidden">
        <div className="overflow-x-auto min-h-[380px]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-amber-200/80 text-[10px] font-mono font-bold uppercase tracking-wider text-[#64748B]">
                <th className="py-3 px-4">Decision Maker</th>
                <th className="py-3 px-3">Role / Title</th>
                <th className="py-3 px-3">Company</th>
                <th className="py-3 px-3">Department</th>
                <th className="py-3 px-4 text-right">Actions &amp; Contact</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100/60 text-xs text-[#1E293B]">
              {loading ? (
                <tr>
                  <td colSpan={5} className="py-16 text-center text-slate-400">
                    <div className="flex flex-col items-center gap-2">
                      <Loader2 className="w-5 h-5 animate-spin text-amber-600" />
                      <span>Loading decision makers…</span>
                    </div>
                  </td>
                </tr>
              ) : people.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-16 text-center text-slate-400">
                    No contacts matched your filters.
                  </td>
                </tr>
              ) : (
                people.map((p) => (
                  <tr
                    key={p.id}
                    onClick={() => handleViewDossier(p)}
                    className="hover:bg-amber-50/35 cursor-pointer transition-colors"
                  >
                    <td className="py-3 px-4">
                      <div className="font-semibold text-slate-900">{p.full_name}</div>
                      {p.location && (
                        <div className="flex items-center gap-1 text-[10px] text-slate-400 mt-0.5">
                          <MapPin className="w-2.5 h-2.5 shrink-0" />
                          <span className="truncate max-w-[180px]">{p.location}</span>
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      <div className="text-slate-800 font-medium max-w-[260px] truncate" title={p.title}>
                        {p.title || 'Decision Maker'}
                      </div>
                      {p.standardized_title && (
                        <div className="text-[10px] text-amber-700 font-mono truncate max-w-[240px]">
                          {p.standardized_title}
                        </div>
                      )}
                    </td>

                    <td className="py-3 px-3">
                      <div className="flex items-center gap-2">
                        <CompanyLogo
                          logoUrl={p.company_logo}
                          domain={p.company_domain}
                          name={p.company_name}
                          size="sm"
                        />
                        <div className="min-w-0">
                          <div className="font-medium text-slate-800 truncate max-w-[160px]">
                            {p.company_name || '—'}
                          </div>
                          <div className="text-[10px] text-slate-400 font-mono truncate max-w-[160px]">
                            {p.company_domain || ''}
                          </div>
                        </div>
                      </div>
                    </td>

                    <td className="py-3 px-3 text-slate-600 font-medium whitespace-nowrap">
                      {formatDepartment(p.department)}
                    </td>

                    <td className="py-3 px-4 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center justify-end gap-1.5">
                        {p.work_email ? (
                          <button
                            type="button"
                            onClick={async () => {
                              const ok = await copyToClipboard(p.work_email!);
                              if (ok) toast.success('Copied email');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono text-[11px] inline-flex items-center gap-1 cursor-pointer"
                            title="Copy verified email"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span className="max-w-[160px] truncate">{p.work_email}</span>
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
                            <span>Find Email</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={enrichingId === p.id}
                          onClick={() => handleEnrichPerson(p)}
                          className="px-2.5 py-1.5 rounded-lg border border-amber-200/80 bg-white hover:bg-amber-50 text-amber-800 text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                          title="Unlock full profile & contact via LeadOcean"
                        >
                          {enrichingId === p.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3" />
                          )}
                          <span>Enrich</span>
                        </button>

                        <button
                          type="button"
                          disabled={openingId === p.id}
                          onClick={() => handleViewDossier(p)}
                          className="px-3 py-1.5 rounded-lg text-[11px] font-bold text-white bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-60"
                        >
                          {openingId === p.id ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : (
                            <Sparkles className="w-3 h-3 text-amber-200" />
                          )}
                          <span>View Dossier</span>
                        </button>

                        {p.linkedin_url && (
                          <a
                            href={p.linkedin_url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-amber-700"
                            title="Open LinkedIn Profile"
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

        {/* Footer Pagination + Rows Selector */}
        <div className="px-4 py-3 border-t border-amber-200/80 bg-[#F8FAFC] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs text-slate-600">
          <div className="flex items-center space-x-3">
            <span>
              Showing <strong className="text-slate-900 font-mono">{people.length}</strong> of{' '}
              <strong className="text-slate-900 font-mono">{totalCount.toLocaleString()}</strong> contacts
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
