import React, { useCallback, useEffect, useState } from 'react';
import {
  Building2,
  ChevronLeft,
  ChevronRight,
  Coins,
  RefreshCw,
  Sparkles,
  Zap
} from 'lucide-react';
import { toast } from 'sonner';
import { fetchCreditLedgerAnalytics, fetchLiveProviderBalances } from '@/services/dataService';
import type { Client, CreditLedgerAnalyticsResponse } from '@shared/types';

interface CreditLedgerViewProps {
  selectedClientId: string | null;
  clients?: Client[];
  refreshTrigger?: number;
}

const EMPTY_ANALYTICS: CreditLedgerAnalyticsResponse = {
  rows: [],
  total: 0,
  page: 1,
  pageSize: 20,
  summary: {
    totalCredits: 0,
    totalCostUsd: 0,
    cacheHits: 0,
    cacheSavingsUsd: 0
  },
  clientBreakdown: []
};

function formatOperationLabel(op?: string | null, credits?: number): string {
  if (op === 'contact_unlock_mobile' || op === 'mobile_unlock') return 'Phone Number Unlock';
  if (op === 'contact_unlock') {
    return Number(credits) === 0.5 ? 'Half Contact Unmasking' : 'Full Contact Unmasking';
  }
  if (op === 'company_roster_scan') return 'Company Roster Extraction';
  if (op === 'email_permutation_verification' || op === 'permutation_verify') {
    return '15-Permutation Verification';
  }
  if (op === 'cache_reveal' || Number(credits) === 0) return '0-Credit Instant Reveal';
  return op ? op.replace(/_/g, ' ') : 'Contact Reveal';
}

export const CreditLedgerView: React.FC<CreditLedgerViewProps> = ({
  selectedClientId,
  clients = [],
  refreshTrigger = 0
}) => {
  const [analytics, setAnalytics] = useState<CreditLedgerAnalyticsResponse>(EMPTY_ANALYTICS);
  const [balances, setBalances] = useState<any>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState(false);
  const [loadingBalances, setLoadingBalances] = useState(false);

  const [selectedProvider, setSelectedProvider] = useState<string>('all');
  const [clientFilter, setClientFilter] = useState<string>(selectedClientId || 'all');
  const [page, setPage] = useState(1);
  const pageSize = 20;

  useEffect(() => {
    setClientFilter(selectedClientId || 'all');
    setPage(1);
  }, [selectedClientId]);

  const loadBalances = useCallback(async () => {
    setLoadingBalances(true);
    try {
      const bal = await fetchLiveProviderBalances();
      setBalances(bal);
    } catch {
      toast.error('Failed to load live provider balances');
    } finally {
      setLoadingBalances(false);
    }
  }, []);

  const loadAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const data = await fetchCreditLedgerAnalytics({
        page,
        pageSize,
        provider: selectedProvider,
        clientId: clientFilter === 'all' ? null : clientFilter
      });
      setAnalytics(data);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to load credit ledger analytics');
    } finally {
      setLoadingAnalytics(false);
    }
  }, [page, pageSize, selectedProvider, clientFilter]);

  useEffect(() => {
    loadBalances();
  }, [loadBalances, refreshTrigger]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics, refreshTrigger]);

  const handleRefreshAll = async () => {
    await Promise.all([loadBalances(), loadAnalytics()]);
    toast.success('Credit ledger synced');
  };

  const leadoceanRemaining = balances?.leadocean?.remainingCredits;
  const reoonDaily = Number(balances?.reoon?.data?.remaining_daily_credits ?? 0);
  const reoonInstant = Number(balances?.reoon?.data?.remaining_instant_credits ?? 0);
  const reoonTotal = reoonDaily + reoonInstant;
  const totalPages = Math.max(1, Math.ceil((analytics.total || 0) / pageSize));

  return (
    <div className="space-y-6 pb-10">
      {/* Header */}
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <Coins className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">API Credit &amp; Spend Ledger</h2>
            <p className="text-xs text-slate-500">
              Server-enforced credit tracking, per-client consumption, and zero-credit cache savings
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRefreshAll}
          disabled={loadingBalances || loadingAnalytics}
          className="px-3.5 py-2 rounded-xl btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loadingBalances || loadingAnalytics ? 'animate-spin' : ''}`} />
          Sync Live Balances
        </button>
      </div>

      {/* Top 4 KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {/* LeadOcean Balance */}
        <div className="soft-card p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between">
            <div className="space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                LeadOcean Registry Credits
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-nums text-slate-900">
                  {loadingBalances
                    ? '…'
                    : leadoceanRemaining !== null && leadoceanRemaining !== undefined
                    ? Number(leadoceanRemaining).toLocaleString()
                    : balances?.leadocean?.ok
                    ? 'Connected'
                    : '—'}
                </span>
                {balances?.leadocean?.ok && (
                  <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded-md border border-amber-200">
                    Active
                  </span>
                )}
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <Zap className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-amber-100/80 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              Cost per unlock: <strong className="text-slate-800">1 Credit</strong>
            </span>
            <span className="font-mono">~$0.05/ea</span>
          </div>
        </div>

        {/* Reoon Balance */}
        <div className="soft-card p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between">
            <div className="space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Reoon Verifier Credits
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-nums text-slate-900">
                  {loadingBalances ? '…' : balances?.reoon?.ok ? reoonTotal.toLocaleString() : '—'}
                </span>
                <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-md border border-emerald-200">
                  Instant + Daily
                </span>
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-700 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-amber-100/80 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              Daily: <strong className="text-slate-800 font-mono">{reoonDaily.toLocaleString()}</strong>
            </span>
            <span>
              Instant: <strong className="text-slate-800 font-mono">{reoonInstant.toLocaleString()}</strong>
            </span>
          </div>
        </div>

        {/* Cumulative Spend */}
        <div className="soft-card p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between">
            <div className="space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Total Credits Consumed
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-nums text-slate-900">
                  {loadingAnalytics ? '…' : analytics.summary.totalCredits.toLocaleString()}
                </span>
                <span className="text-[10px] font-semibold text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded-md">
                  All History
                </span>
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center shrink-0">
              <Coins className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-amber-100/80 flex items-center justify-between text-[11px] text-slate-500">
            <span>Estimated Spend</span>
            <strong className="font-mono text-amber-800">${analytics.summary.totalCostUsd.toFixed(2)}</strong>
          </div>
        </div>

        {/* Zero-Credit Cache Savings */}
        <div className="soft-card p-5 flex flex-col justify-between">
          <div className="flex items-start justify-between">
            <div className="space-y-1">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Zero-Credit Cache Savings
              </span>
              <div className="flex items-baseline gap-2">
                <span className="text-2xl font-bold font-mono-nums text-emerald-600">
                  ${loadingAnalytics ? '…' : analytics.summary.cacheSavingsUsd.toFixed(2)}
                </span>
                <span className="text-[10px] font-semibold text-emerald-700 bg-emerald-50 px-1.5 py-0.5 rounded-md border border-emerald-200">
                  $0.00 Cost
                </span>
              </div>
            </div>
            <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center shrink-0">
              <Sparkles className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-amber-100/80 flex items-center justify-between text-[11px] text-slate-500">
            <span>
              Cache reveals: <strong className="text-emerald-700 font-mono">{analytics.summary.cacheHits.toLocaleString()}</strong>
            </span>
            <span className="text-emerald-600 font-medium">DB Cache Hit</span>
          </div>
        </div>
      </div>

      {/* Per-Client Credit Consumption Breakdown */}
      <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs overflow-hidden">
        <div className="px-6 py-4 border-b border-amber-100/80 bg-slate-50/40">
          <h3 className="font-semibold text-sm text-slate-900 flex items-center gap-2">
            <Building2 className="w-4 h-4 text-amber-600" />
            <span>Client Credit Consumption Breakdown</span>
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Aggregated credit accounting across all workspaces and system operations
          </p>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-amber-200/80 bg-slate-50/70 text-slate-500 font-semibold uppercase tracking-wider text-[10px]">
                <th className="px-6 py-3.5">Client Account</th>
                <th className="px-4 py-3.5 text-right">Direct Unlocks</th>
                <th className="px-4 py-3.5 text-right">Company Scans</th>
                <th className="px-4 py-3.5 text-right">Reoon Permutations</th>
                <th className="px-4 py-3.5 text-right">Zero-Cost Cache Hits</th>
                <th className="px-4 py-3.5 text-right">Total Credits</th>
                <th className="px-6 py-3.5 text-right">Est. Spend (USD)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100/60">
              {analytics.clientBreakdown.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-slate-400">
                    No client transactions recorded yet.
                  </td>
                </tr>
              ) : (
                analytics.clientBreakdown.map((item) => (
                  <tr key={item.clientId} className="hover:bg-slate-50/60 transition-colors">
                    <td className="px-6 py-3.5">
                      <div className="flex items-center gap-2.5">
                        <div className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center font-bold text-xs shrink-0">
                          {item.clientName.charAt(0)}
                        </div>
                        <div>
                          <span className="font-semibold text-slate-900 block">{item.clientName}</span>
                          <span className="text-[10px] text-slate-400 font-mono">
                            {item.clientId === 'admin_internal' ? 'Platform Internal' : item.clientId}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-slate-700">
                      {item.leadoceanUnlocks.toLocaleString()}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-slate-700">
                      {item.companyScans.toLocaleString()}
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono text-slate-700">
                      {item.reoonPermutations.toLocaleString()}
                    </td>
                    <td className="px-4 py-3.5 text-right">
                      <span className="inline-flex items-center gap-1 font-mono text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded-md font-semibold">
                        {item.cacheHits.toLocaleString()} ($0)
                      </span>
                    </td>
                    <td className="px-4 py-3.5 text-right font-mono font-bold text-slate-900">
                      {item.totalCredits.toLocaleString()}
                    </td>
                    <td className="px-6 py-3.5 text-right font-mono font-bold text-amber-700">
                      ${item.totalCostUsd.toFixed(2)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Real-Time Audit Ledger Feed */}
      <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-amber-100/80 flex flex-col md:flex-row md:items-center md:justify-between gap-4 bg-slate-50/40">
          <div>
            <h3 className="font-semibold text-sm text-slate-900 flex items-center gap-2">
              <Coins className="w-4 h-4 text-amber-600" />
              <span>Real-Time Audit Ledger Feed</span>
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Paginated audit log of every enrichment call and zero-credit cache reveal
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="apple-segmented">
              {[
                { id: 'all', label: 'All Providers' },
                { id: 'leadocean', label: 'LeadOcean' },
                { id: 'reoon', label: 'Reoon Verifier' },
                { id: 'cache', label: 'Cache Reveals ($0)' }
              ].map((prov) => (
                <button
                  key={prov.id}
                  type="button"
                  onClick={() => {
                    setSelectedProvider(prov.id);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-full text-xs font-semibold whitespace-nowrap transition-all cursor-pointer ${
                    selectedProvider === prov.id
                      ? 'bg-[#D97706] text-white shadow-xs'
                      : 'text-[#64748B] hover:text-[#1E293B] hover:bg-slate-200/50'
                  }`}
                >
                  {prov.label}
                </button>
              ))}
            </div>

            {clients.length > 0 && (
              <select
                value={clientFilter}
                onChange={(e) => {
                  setClientFilter(e.target.value);
                  setPage(1);
                }}
                className="text-xs border border-amber-200/80 rounded-xl px-3 py-1.5 bg-white text-slate-700 font-medium focus:outline-none cursor-pointer"
              >
                <option value="all">All Clients &amp; Admin</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-amber-200/80 bg-slate-50/70 text-slate-500 font-semibold uppercase tracking-wider text-[10px]">
                <th className="px-6 py-3">Timestamp</th>
                <th className="px-4 py-3">Client</th>
                <th className="px-4 py-3">Source Engine</th>
                <th className="px-4 py-3">Operation</th>
                <th className="px-6 py-3">Target Subject</th>
                <th className="px-4 py-3 text-right">Credits Used</th>
                <th className="px-6 py-3 text-right">Est. Cost ($)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100/60">
              {loadingAnalytics ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                    <RefreshCw className="w-5 h-5 animate-spin mx-auto text-amber-600 mb-2" />
                    Loading audit transactions…
                  </td>
                </tr>
              ) : analytics.rows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-6 py-10 text-center text-slate-400">
                    No transactions match the selected filters.
                  </td>
                </tr>
              ) : (
                analytics.rows.map((log) => (
                  <tr key={log.id} className="hover:bg-slate-50/50 transition-colors font-mono">
                    <td className="px-6 py-3 text-slate-500 whitespace-nowrap text-[11px]">
                      {new Date(log.created_at).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                        second: '2-digit'
                      })}
                    </td>

                    <td className="px-4 py-3 font-sans font-medium text-slate-800 whitespace-nowrap">
                      {log.client_name || (log.client_id ? 'Workspace' : 'Admin / System')}
                    </td>

                    <td className="px-4 py-3 whitespace-nowrap">
                      {log.provider === 'leadocean' || log.provider === 'ai_ark' ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-amber-50 text-amber-700 border border-amber-100">
                          LeadOcean
                        </span>
                      ) : log.provider === 'reoon' ? (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-blue-50 text-blue-700 border border-blue-100">
                          Reoon Verifier
                        </span>
                      ) : (
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-100">
                          Central Cache
                        </span>
                      )}
                    </td>

                    <td className="px-4 py-3 font-sans text-slate-700 whitespace-nowrap">
                      {formatOperationLabel(log.operation, log.credits_used)}
                    </td>

                    <td className="px-6 py-3 font-sans text-slate-800">
                      <div className="truncate max-w-xs">
                        <span className="font-medium">{log.target_name || log.target_domain || '—'}</span>
                        {log.target_email && (
                          <span className="block text-[11px] text-slate-500 font-mono truncate">
                            {log.target_email}
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="px-4 py-3 text-right font-bold text-slate-900">
                      {Number(log.credits_used) === 0 ? (
                        <span className="text-emerald-600 font-semibold">0 Credits</span>
                      ) : (
                        <span>{log.credits_used}</span>
                      )}
                    </td>

                    <td className="px-6 py-3 text-right font-bold text-slate-700">
                      {Number(log.cost_usd) === 0 ? (
                        <span className="text-emerald-600 font-semibold">$0.00</span>
                      ) : (
                        `$${Number(log.cost_usd).toFixed(3)}`
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        <div className="px-6 py-3 border-t border-amber-100/80 flex items-center justify-between text-xs text-slate-500 bg-white">
          <span>
            Showing page <strong className="text-slate-800 font-mono">{page}</strong> of{' '}
            <strong className="text-slate-800 font-mono">{totalPages}</strong> ({analytics.total.toLocaleString()} total entries)
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1 || loadingAnalytics}
              className="p-1.5 rounded-lg border border-amber-200/80 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              disabled={page >= totalPages || loadingAnalytics}
              className="p-1.5 rounded-lg border border-amber-200/80 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
