import React, { useEffect, useState } from 'react';
import { Coins, RefreshCw } from 'lucide-react';
import { fetchCreditLedgerEntries, fetchLiveProviderBalances } from '@/services/dataService';

interface CreditLedgerViewProps {
  selectedClientId: string | null;
}

export const CreditLedgerView: React.FC<CreditLedgerViewProps> = ({ selectedClientId }) => {
  const [entries, setEntries] = useState<any[]>([]);
  const [balances, setBalances] = useState<any>(null);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    Promise.all([fetchCreditLedgerEntries(selectedClientId), fetchLiveProviderBalances()])
      .then(([rows, bal]) => {
        setEntries(rows);
        setBalances(bal);
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, [selectedClientId]);

  const totalCredits = entries.reduce((sum, e) => sum + Number(e.credits_used || 0), 0);
  const totalUsd = entries.reduce((sum, e) => sum + Number(e.cost_usd || 0), 0);

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Coins className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">API Credit Ledger (Server-Enforced)</h2>
            <p className="text-xs text-slate-500">Immutable server-logged spend across LeadOcean &amp; Reoon</p>
          </div>
        </div>
        <button
          type="button"
          onClick={load}
          className="px-3 py-1.5 rounded-xl btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
        <div className="soft-card p-4">
          <div className="text-[11px] font-bold uppercase text-slate-500">Credits Logged (Recent 200)</div>
          <div className="text-2xl font-bold font-mono-nums text-slate-900 mt-1">{totalCredits}</div>
        </div>
        <div className="soft-card p-4">
          <div className="text-[11px] font-bold uppercase text-slate-500">Estimated Cost</div>
          <div className="text-2xl font-bold font-mono-nums text-amber-800 mt-1">${totalUsd.toFixed(2)}</div>
        </div>
        <div className="soft-card p-4">
          <div className="text-[11px] font-bold uppercase text-slate-500">Reoon Daily / Instant</div>
          <div className="text-lg font-bold font-mono-nums text-slate-900 mt-1">
            {balances?.reoon?.ok
              ? `${balances.reoon.data?.remaining_daily_credits ?? 0} / ${
                  balances.reoon.data?.remaining_instant_credits ?? 0
                }`
              : '—'}
          </div>
        </div>
        <div className="soft-card p-4">
          <div className="text-[11px] font-bold uppercase text-slate-500">LeadOcean Status</div>
          <div className="text-lg font-bold font-mono-nums text-slate-900 mt-1">
            {balances?.leadocean?.ok ? 'Connected' : '—'}
          </div>
        </div>
      </div>

      <div className="bg-white rounded-2xl border border-amber-200/80 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-amber-50/50 border-b border-amber-100 text-[11px] font-bold uppercase tracking-wider text-slate-600">
                <th className="py-3 px-4">Time</th>
                <th className="py-3 px-3">Provider</th>
                <th className="py-3 px-3">Operation</th>
                <th className="py-3 px-3">Target</th>
                <th className="py-3 px-3">Credits</th>
                <th className="py-3 px-4">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {entries.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    No credit transactions recorded yet.
                  </td>
                </tr>
              ) : (
                entries.map((e) => (
                  <tr key={e.id} className="hover:bg-amber-50/30">
                    <td className="py-2.5 px-4 font-mono text-[11px] text-slate-500">
                      {new Date(e.created_at).toLocaleString()}
                    </td>
                    <td className="py-2.5 px-3 font-semibold uppercase text-[11px] text-slate-800">{e.provider}</td>
                    <td className="py-2.5 px-3 text-slate-700">{e.operation}</td>
                    <td className="py-2.5 px-3 text-slate-600">
                      {e.target_name || e.target_email || e.target_domain || '—'}
                    </td>
                    <td className="py-2.5 px-3 font-mono font-bold text-slate-900">{e.credits_used}</td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`px-2 py-0.5 rounded text-[10px] font-mono ${
                          e.status === 'success' ? 'bg-emerald-50 text-emerald-700' : 'bg-slate-100 text-slate-600'
                        }`}
                      >
                        {e.status}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
