import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, RefreshCw, RotateCcw, Terminal, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { apiJson } from '@/services/apiClient';
import { queuePendingEnrichment, recountMetricsSummary } from '@/services/dataService';
import { formatRelativeTime } from '@shared/dateUtils';

interface EnrichmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedClientId: string | null;
  onUpdated: () => void;
  initialMode?: 'pending' | 'failed' | 'both';
}

interface LiveCompanyRow {
  id: string;
  name: string;
  status: string;
  error_message?: string | null;
  active_jobs_count?: number;
  contacts_count?: number;
  updated_at: string;
}

export const EnrichmentModal: React.FC<EnrichmentModalProps> = ({
  isOpen,
  onClose,
  selectedClientId,
  onUpdated,
  initialMode = 'pending'
}) => {
  const [mode, setMode] = useState<'pending' | 'failed' | 'both'>(initialMode);
  const [enrichingRows, setEnrichingRows] = useState<LiveCompanyRow[]>([]);
  const [recentRows, setRecentRows] = useState<LiveCompanyRow[]>([]);
  const [activeCompanies, setActiveCompanies] = useState(0);
  const [pendingCompanies, setPendingCompanies] = useState(0);
  const [enrichingCompanies, setEnrichingCompanies] = useState(0);
  const [failedCompanies, setFailedCompanies] = useState(0);
  const [blacklistedCompanies, setBlacklistedCompanies] = useState(0);
  const [countsRefreshedAt, setCountsRefreshedAt] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [recounting, setRecounting] = useState(false);
  const [actionLogs, setActionLogs] = useState<string[]>([]);

  const appendLog = useCallback((msg: string) => {
    const ts = new Date().toLocaleTimeString();
    setActionLogs((prev) => [...prev.slice(-20), `[${ts}] ${msg}`]);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = selectedClientId ? `?clientId=${encodeURIComponent(selectedClientId)}` : '';
      const res = await apiJson<{
        enrichingRows?: LiveCompanyRow[];
        recentRows?: LiveCompanyRow[];
        activeCompanies?: number;
        pendingCompanies?: number;
        enrichingCompanies?: number;
        failedCompanies?: number;
        blacklistedCompanies?: number;
        countsRefreshedAt?: string | null;
      }>(`/api/tam/jobs${qs}`);

      setEnrichingRows(res.enrichingRows || []);
      setRecentRows(res.recentRows || []);
      setActiveCompanies(res.activeCompanies || 0);
      setPendingCompanies(res.pendingCompanies || 0);
      setEnrichingCompanies(res.enrichingCompanies || 0);
      setFailedCompanies(res.failedCompanies || 0);
      setBlacklistedCompanies(res.blacklistedCompanies || 0);
      setCountsRefreshedAt(res.countsRefreshedAt || null);
    } catch {
      // non-blocking poll blip
    } finally {
      setLoading(false);
    }
  }, [selectedClientId]);

  useEffect(() => {
    if (!isOpen) return;
    setMode(initialMode);
    load();
    const id = setInterval(load, 3000);
    return () => clearInterval(id);
  }, [isOpen, initialMode, load]);

  // Auto-refresh snapshot totals every 15s while modal is open and batch is actively running
  useEffect(() => {
    if (!isOpen) return;
    if (enrichingCompanies <= 0 && pendingCompanies <= 0) return;
    const id = setInterval(() => {
      recountMetricsSummary(selectedClientId)
        .then(() => load())
        .catch(() => {});
    }, 15_000);
    return () => clearInterval(id);
  }, [isOpen, enrichingCompanies, pendingCompanies, selectedClientId, load]);

  const totalCompanies =
    activeCompanies + pendingCompanies + enrichingCompanies + failedCompanies + blacklistedCompanies;
  const doneCompanies = activeCompanies + failedCompanies + blacklistedCompanies;
  const progressPct = totalCompanies > 0 ? Math.min(100, Math.round((doneCompanies / totalCompanies) * 100)) : 0;

  const displayedRows = useMemo(() => {
    const combined = [...enrichingRows, ...recentRows];
    if (mode === 'failed') return recentRows.filter((r) => r.status === 'failed');
    return combined.slice(0, 30);
  }, [mode, enrichingRows, recentRows]);

  const terminalLogs = useMemo(() => {
    const liveLines = [...enrichingRows.slice(0, 10), ...recentRows.slice(0, 15)]
      .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at))
      .slice(0, 20)
      .map((r) => {
        const ts = new Date(r.updated_at).toLocaleTimeString();
        const icon =
          r.status === 'active_pool'
            ? '✓'
            : r.status === 'enriching'
            ? '▶'
            : r.status === 'blacklisted'
            ? '⊘'
            : '✕';
        const extra =
          r.status === 'active_pool'
            ? ` (${r.active_jobs_count || 0} jobs, ${r.contacts_count || 0} contacts)`
            : r.error_message
            ? ` — ${r.error_message}`
            : '';
        return `[${ts}] ${icon} ${r.name} [${r.status}]${extra}`;
      });
    return [...actionLogs, ...liveLines].slice(-25);
  }, [actionLogs, enrichingRows, recentRows]);

  if (!isOpen) return null;

  const handleRecount = async () => {
    setRecounting(true);
    try {
      await recountMetricsSummary(selectedClientId);
      await load();
      onUpdated();
      appendLog('Snapshot totals recounted from database.');
      toast.success('Counts refreshed');
    } catch (err: any) {
      toast.error(err?.message || 'Recount failed');
    } finally {
      setRecounting(false);
    }
  };

  const handleRetryFailed = async () => {
    setRetrying(true);
    try {
      const res = await queuePendingEnrichment({
        clientId: selectedClientId,
        mode: 'failed',
        limit: 'all'
      });
      const msg = `Reset ${res.queued} failed companies back to pending_enrichment — worker picks them up automatically.`;
      appendLog(msg);
      toast.success(msg);
      await recountMetricsSummary(selectedClientId).catch(() => {});
      await load();
      onUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to reset failed companies');
    } finally {
      setRetrying(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl bg-white rounded-2xl border border-amber-200/80 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-amber-200/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#FFFBEB] text-[#D97706] flex items-center justify-center border border-[#FDE68A]">
              <Zap className={`w-5 h-5 ${enrichingCompanies > 0 ? 'animate-pulse' : ''}`} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#1E293B]">Baseline Enrichment Worker (Automatic)</h2>
              <p className="text-[11px] text-[#64748B]">
                5-lane sliding pool — new uploads enrich automatically, no button press needed
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4 text-xs">
          {/* Live progress & freshness strip */}
          <div className="px-3 py-2.5 rounded-xl bg-amber-50/70 border border-amber-200/80 text-[11px] text-amber-900 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>
                  {enrichingCompanies > 0
                    ? `Enriching ${enrichingCompanies} live right now`
                    : pendingCompanies > 0
                    ? 'Waiting for worker pickup'
                    : 'All companies processed'}
                </strong>{' '}
                <span className="text-amber-700">
                  {totalCompanies > 0 ? `• ${doneCompanies.toLocaleString()} / ${totalCompanies.toLocaleString()} done (${progressPct}%)` : ''}
                  {countsRefreshedAt ? ` • updated ${formatRelativeTime(countsRefreshedAt)}` : ''}
                </span>
              </span>
              <button
                type="button"
                disabled={recounting}
                onClick={handleRecount}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white border border-amber-300 text-amber-800 font-semibold hover:bg-amber-50 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3 h-3 ${recounting ? 'animate-spin' : ''}`} />
                <span>{recounting ? 'Recounting…' : 'Recount'}</span>
              </button>
            </div>
            {totalCompanies > 0 && (
              <div className="w-full h-2 rounded-full bg-amber-200/60 overflow-hidden">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#D97706] to-emerald-500 transition-all duration-500"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
            )}
          </div>

          {/* Live Counters */}
          <div className="grid grid-cols-4 gap-2">
            <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-blue-700">{enrichingCompanies}</div>
              <div className="text-[10px] text-blue-700 font-semibold">Running Now</div>
            </div>
            <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-[#D97706]">{pendingCompanies.toLocaleString()}</div>
              <div className="text-[10px] text-[#D97706] font-semibold">Pending</div>
            </div>
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-emerald-700">{activeCompanies.toLocaleString()}</div>
              <div className="text-[10px] text-emerald-700 font-semibold">Active</div>
            </div>
            <div className="bg-red-50/60 border border-red-200 rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-red-700">
                {failedCompanies.toLocaleString()}
                {blacklistedCompanies > 0 ? (
                  <span className="text-[10px] text-slate-500 font-normal ml-1">/{blacklistedCompanies} 404</span>
                ) : null}
              </div>
              <div className="text-[10px] text-red-700 font-semibold">Failed</div>
            </div>
          </div>

          {/* View Filter Tabs */}
          <div className="flex items-center space-x-1 p-1 bg-slate-100 rounded-xl border border-amber-200/80">
            <button
              type="button"
              onClick={() => setMode('pending')}
              className={`flex-1 py-1.5 text-[11px] font-semibold rounded-lg transition-all cursor-pointer ${
                mode === 'pending' ? 'bg-white text-[#D97706] shadow-xs' : 'text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              Live Activity ({displayedRows.length})
            </button>
            <button
              type="button"
              onClick={() => setMode('failed')}
              className={`flex-1 py-1.5 text-[11px] font-semibold rounded-lg transition-all cursor-pointer ${
                mode === 'failed' ? 'bg-white text-red-700 shadow-xs' : 'text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              Recent Failed ({recentRows.filter((r) => r.status === 'failed').length})
            </button>
          </div>

          {/* Timestamped Live Activity Log */}
          <div className="bg-[#F8FAFC] border border-amber-200/80 rounded-xl p-3 text-[#1E293B] font-mono text-[11px] h-40 overflow-y-auto space-y-1">
            <div className="text-[#64748B] text-[10px] flex items-center justify-between border-b border-amber-200/80 pb-1 mb-1 font-bold">
              <span className="flex items-center space-x-1">
                <Terminal className="w-3 h-3 text-[#D97706]" />
                <span>LIVE DIRECT QUEUE ACTIVITY</span>
              </span>
              {enrichingCompanies > 0 && (
                <span className="text-emerald-700 flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" /> WORKING
                </span>
              )}
            </div>
            {terminalLogs.length === 0 ? (
              <div className="text-[#94A3B8] italic">
                {loading ? 'Loading live worker activity…' : 'Idle — worker automatically starts when new companies are uploaded.'}
              </div>
            ) : (
              terminalLogs.map((line, i) => (
                <div key={i} className="truncate" title={line}>
                  {line}
                </div>
              ))
            )}
          </div>

          {/* Live Company Rows */}
          <div className="border border-amber-200/80 rounded-xl divide-y divide-slate-100 max-h-48 overflow-y-auto">
            {loading && displayedRows.length === 0 ? (
              <div className="py-6 text-center text-slate-400">Loading live queue…</div>
            ) : displayedRows.length === 0 ? (
              <div className="py-6 text-center text-slate-400">
                {mode === 'failed' ? 'No recent failed companies.' : 'No active or recent enrichment activity.'}
              </div>
            ) : (
              displayedRows.map((r) => (
                <div key={r.id} className="px-3.5 py-2 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="font-semibold text-slate-800 truncate">{r.name}</div>
                    <div className="text-[10px] text-slate-400 font-mono truncate">
                      {new Date(r.updated_at).toLocaleTimeString()}
                      {r.status === 'active_pool'
                        ? ` · ${r.active_jobs_count || 0} active jobs · ${r.contacts_count || 0} contacts`
                        : r.error_message
                        ? ` · ${r.error_message}`
                        : ''}
                    </div>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded text-[10px] font-mono shrink-0 ${
                      r.status === 'active_pool'
                        ? 'bg-emerald-50 text-emerald-700'
                        : r.status === 'failed'
                        ? 'bg-red-50 text-red-700'
                        : r.status === 'enriching'
                        ? 'bg-blue-50 text-blue-700'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {r.status}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-6 py-3.5 bg-[#F8FAFC] border-t border-amber-200/80 flex items-center justify-between">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-1.5 text-xs font-semibold text-[#1E293B] bg-white border border-amber-200/80 hover:bg-slate-50 rounded-xl cursor-pointer"
          >
            Close
          </button>

          <button
            type="button"
            disabled={retrying || failedCompanies === 0}
            onClick={handleRetryFailed}
            className="px-4 py-1.5 rounded-xl btn-amber-primary text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {retrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
            <span>Retry Failed ({failedCompanies})</span>
          </button>
        </div>
      </div>
    </div>
  );
};
