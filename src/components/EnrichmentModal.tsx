import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2, Play, RefreshCw, Sliders, Terminal, X, Zap } from 'lucide-react';
import { toast } from 'sonner';
import { apiJson } from '@/services/apiClient';
import { queuePendingEnrichment } from '@/services/dataService';
import { supabase } from '@/lib/supabase';
import type { BackgroundJobRecord } from '@shared/types';

interface EnrichmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedClientId: string | null;
  onUpdated: () => void;
  initialMode?: 'pending' | 'failed' | 'both';
}

export const EnrichmentModal: React.FC<EnrichmentModalProps> = ({
  isOpen,
  onClose,
  selectedClientId,
  onUpdated,
  initialMode = 'pending'
}) => {
  const [mode, setMode] = useState<'pending' | 'failed' | 'both'>(initialMode);
  const [concurrency, setConcurrency] = useState<number>(50);
  const [batchLimit, setBatchLimit] = useState<number | 'all'>(100);
  const [jobs, setJobs] = useState<BackgroundJobRecord[]>([]);
  const [companyNames, setCompanyNames] = useState<Record<string, string>>({});
  const [pendingCompanies, setPendingCompanies] = useState(0);
  const [failedCompanies, setFailedCompanies] = useState(0);
  const [loading, setLoading] = useState(false);
  const [queuing, setQueuing] = useState(false);
  const [actionLogs, setActionLogs] = useState<string[]>([]);

  const appendLog = useCallback((msg: string) => {
    const ts = new Date().toLocaleTimeString();
    setActionLogs((prev) => [...prev.slice(-30), `[${ts}] ${msg}`]);
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const qs = selectedClientId ? `?clientId=${encodeURIComponent(selectedClientId)}` : '';
      const res = await apiJson<{ jobs: BackgroundJobRecord[]; pendingCompanies: number }>(`/api/tam/jobs${qs}`);
      const jobRows = res.jobs || [];
      setJobs(jobRows);
      setPendingCompanies(res.pendingCompanies || 0);

      // Resolve company names for payload.companyId entries
      const ids = Array.from(
        new Set(
          jobRows
            .map((j) => j.payload?.companyId)
            .filter((id): id is string => Boolean(id && typeof id === 'string'))
        )
      );
      if (ids.length > 0) {
        const { data: compRows } = await supabase
          .from('master_companies')
          .select('id, name')
          .in('id', ids.slice(0, 100));
        if (compRows) {
          const map: Record<string, string> = {};
          for (const c of compRows) {
            map[c.id] = c.name;
          }
          setCompanyNames((prev) => ({ ...prev, ...map }));
        }
      }

      // Count failed companies in current scope
      const failedQ = selectedClientId
        ? supabase
            .from('master_companies')
            .select('id, client_tams!inner(client_id)', { count: 'exact', head: true })
            .eq('client_tams.client_id', selectedClientId)
            .eq('status', 'failed')
        : supabase
            .from('master_companies')
            .select('id', { count: 'exact', head: true })
            .eq('status', 'failed');
      const { count: fCount } = await failedQ;
      setFailedCompanies(fCount || 0);
    } catch {
      // Non-blocking poll error
    } finally {
      setLoading(false);
    }
  }, [selectedClientId]);

  useEffect(() => {
    if (!isOpen) return;
    setMode(initialMode);
    load();
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [isOpen, initialMode, load]);

  const queueStats = useMemo(() => {
    let queued = 0;
    let running = 0;
    let completed = 0;
    let failed = 0;
    for (const j of jobs) {
      if (j.status === 'queued') queued++;
      else if (j.status === 'running') running++;
      else if (j.status === 'completed') completed++;
      else if (j.status === 'failed') failed++;
    }
    const activeTotal = queued + running + completed + failed;
    const doneTotal = completed + failed;
    const percent = activeTotal > 0 && (queued > 0 || running > 0) ? Math.round((doneTotal / activeTotal) * 100) : 0;
    return { queued, running, completed, failed, percent };
  }, [jobs]);

  const targetCount =
    mode === 'pending'
      ? pendingCompanies
      : mode === 'failed'
      ? failedCompanies
      : pendingCompanies + failedCompanies;

  const terminalLogs = useMemo(() => {
    const jobLines = jobs.slice(0, 20).map((j) => {
      const ts = new Date(j.updated_at || j.created_at).toLocaleTimeString();
      const cid = j.payload?.companyId;
      const label =
        j.payload?.companyName ||
        (cid ? companyNames[cid] || `Company ${String(cid).slice(0, 8)}` : j.job_type);
      const icon =
        j.status === 'completed'
          ? '✓'
          : j.status === 'failed'
          ? '✕'
          : j.status === 'running'
          ? '▶'
          : '•';
      const detail = j.error_message
        ? ` — ${j.error_message}`
        : j.progress?.stage
        ? ` (${j.progress.stage})`
        : '';
      return `[${ts}] ${icon} ${label} [${j.status}]${detail}`;
    });
    return [...actionLogs, ...jobLines].slice(-30);
  }, [actionLogs, jobs, companyNames]);

  if (!isOpen) return null;

  const handleQueueBatch = async () => {
    setQueuing(true);
    try {
      const res = await queuePendingEnrichment({
        clientId: selectedClientId,
        mode,
        limit: batchLimit,
        concurrency
      });
      const msg = `Queued ${res.queued} companies (${mode}, ${concurrency} threads)${
        res.skippedAlreadyQueued ? ` • ${res.skippedAlreadyQueued} already active` : ''
      }`;
      appendLog(msg);
      toast.success(msg);
      await load();
      onUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to queue companies');
    } finally {
      setQueuing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl bg-white rounded-2xl border border-amber-200/80 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        {/* Header */}
        <div className="px-6 py-4 border-b border-amber-200/80 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-[#FFFBEB] text-[#D97706] flex items-center justify-center border border-[#FDE68A]">
              <Zap className={`w-5 h-5 ${queueStats.running > 0 ? 'animate-pulse' : ''}`} />
            </div>
            <div>
              <h2 className="text-sm font-bold text-[#1E293B]">High-Speed Baseline Enrichment Worker</h2>
              <p className="text-[11px] text-[#64748B]">
                Server-side background queue — safe to close this window anytime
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
          {/* Mode Tabs */}
          <div className="flex items-center space-x-1 p-1 bg-slate-100 rounded-xl border border-amber-200/80">
            <button
              type="button"
              onClick={() => setMode('pending')}
              className={`flex-1 py-1.5 text-[11px] font-semibold rounded-lg transition-all cursor-pointer ${
                mode === 'pending'
                  ? 'bg-white text-[#D97706] shadow-xs'
                  : 'text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              Pending ({pendingCompanies})
            </button>
            <button
              type="button"
              onClick={() => setMode('failed')}
              className={`flex-1 py-1.5 text-[11px] font-semibold rounded-lg transition-all cursor-pointer ${
                mode === 'failed'
                  ? 'bg-white text-[#1E293B] shadow-xs'
                  : 'text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              Failed ({failedCompanies})
            </button>
            <button
              type="button"
              onClick={() => setMode('both')}
              className={`flex-1 py-1.5 text-[11px] font-semibold rounded-lg transition-all cursor-pointer ${
                mode === 'both'
                  ? 'bg-white text-[#1E293B] shadow-xs'
                  : 'text-[#64748B] hover:text-[#1E293B]'
              }`}
            >
              Both ({pendingCompanies + failedCompanies})
            </button>
          </div>

          {/* Concurrency & Batch Limit */}
          <div className="grid grid-cols-2 gap-3 bg-[#F8FAFC] border border-amber-200/80 rounded-xl p-3">
            <div>
              <label className="flex items-center space-x-1 text-[11px] font-semibold text-[#1E293B] mb-1">
                <Sliders className="w-3 h-3 text-[#D97706]" />
                <span>Concurrency:</span>
              </label>
              <select
                value={concurrency}
                onChange={(e) => setConcurrency(Number(e.target.value))}
                className="w-full bg-white border border-amber-200/80 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#1E293B] focus:outline-none focus:border-[#D97706]"
              >
                <option value={10}>10 Threads</option>
                <option value={25}>25 Threads</option>
                <option value={50}>50 Threads (Recommended)</option>
                <option value={100}>100 Threads</option>
                <option value={150}>150 Threads</option>
              </select>
            </div>

            <div>
              <label className="flex items-center space-x-1 text-[11px] font-semibold text-[#1E293B] mb-1">
                <span>Batch Limit:</span>
              </label>
              <select
                value={batchLimit}
                onChange={(e) => {
                  const v = e.target.value;
                  setBatchLimit(v === 'all' ? 'all' : Number(v));
                }}
                className="w-full bg-white border border-amber-200/80 rounded-lg px-2.5 py-1.5 text-xs font-semibold text-[#1E293B] focus:outline-none focus:border-[#D97706]"
              >
                <option value={25}>Next 25</option>
                <option value={50}>Next 50</option>
                <option value={100}>Next 100</option>
                <option value={250}>Next 250</option>
                <option value={500}>Next 500</option>
                <option value={1000}>Next 1,000</option>
                <option value="all">All ({targetCount})</option>
              </select>
            </div>
          </div>

          {/* Active Queue Counters */}
          <div className="grid grid-cols-4 gap-2">
            <div className="bg-[#F8FAFC] border border-amber-200/80 rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-[#1E293B]">{targetCount}</div>
              <div className="text-[10px] text-[#64748B] font-semibold">Eligible</div>
            </div>
            <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-[#D97706]">{queueStats.queued}</div>
              <div className="text-[10px] text-[#D97706] font-semibold">Queued</div>
            </div>
            <div className="bg-blue-50/70 border border-blue-200 rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-blue-700">{queueStats.running}</div>
              <div className="text-[10px] text-blue-700 font-semibold">Running</div>
            </div>
            <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-2.5 text-center">
              <div className="text-base font-bold font-mono text-emerald-700">{queueStats.completed}</div>
              <div className="text-[10px] text-emerald-700 font-semibold">Completed</div>
            </div>
          </div>

          {/* Progress bar when active */}
          {(queueStats.queued > 0 || queueStats.running > 0) && (
            <div className="space-y-1">
              <div className="flex items-center justify-between text-[11px] font-mono text-[#64748B] font-semibold">
                <span className="flex items-center gap-1.5">
                  <RefreshCw className="w-3.5 h-3.5 text-[#D97706] animate-spin" />
                  <span>Worker processing active queue…</span>
                </span>
                <span>{queueStats.percent}%</span>
              </div>
              <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-amber-200/80">
                <div
                  className="h-full bg-[#D97706] transition-all duration-300 rounded-full"
                  style={{ width: `${queueStats.percent}%` }}
                />
              </div>
            </div>
          )}

          {/* Timestamped Live Queue Log Window */}
          <div className="bg-[#F8FAFC] border border-amber-200/80 rounded-xl p-3 text-[#1E293B] font-mono text-[11px] h-36 overflow-y-auto space-y-1">
            <div className="text-[#64748B] text-[10px] flex items-center space-x-1 border-b border-amber-200/80 pb-1 mb-1 font-bold">
              <Terminal className="w-3 h-3 text-[#D97706]" />
              <span>LIVE QUEUE ACTIVITY LOG ({concurrency} THREADS)</span>
            </div>
            {terminalLogs.length === 0 ? (
              <div className="text-[#94A3B8] italic">
                {targetCount > 0
                  ? `Ready. ${targetCount} accounts eligible in '${mode}' mode.`
                  : 'No recent queue events.'}
              </div>
            ) : (
              terminalLogs.map((line, i) => (
                <div key={i} className="truncate" title={line}>
                  {line}
                </div>
              ))
            )}
          </div>

          {/* Recent Jobs List with Company Name/ID */}
          <div className="border border-amber-200/80 rounded-xl divide-y divide-slate-100 max-h-44 overflow-y-auto">
            {loading && jobs.length === 0 ? (
              <div className="py-6 text-center text-slate-400">Loading worker queue…</div>
            ) : jobs.length === 0 ? (
              <div className="py-6 text-center text-slate-400">No recent background jobs.</div>
            ) : (
              jobs.map((j) => {
                const cid = j.payload?.companyId;
                const displayTarget =
                  j.payload?.companyName ||
                  (cid ? companyNames[cid] || `Company ${String(cid).slice(0, 8)}…` : j.job_type);
                return (
                  <div key={j.id} className="px-3.5 py-2 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-800 truncate">{displayTarget}</div>
                      <div className="text-[10px] text-slate-400 font-mono truncate">
                        {j.job_type}
                        {cid ? ` · ${cid}` : ''}
                        {j.error_message ? ` · ${j.error_message}` : ''}
                      </div>
                    </div>
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-mono shrink-0 ${
                        j.status === 'completed'
                          ? 'bg-emerald-50 text-emerald-700'
                          : j.status === 'failed'
                          ? 'bg-red-50 text-red-700'
                          : j.status === 'running'
                          ? 'bg-blue-50 text-blue-700'
                          : 'bg-amber-50 text-amber-800'
                      }`}
                    >
                      {j.status}
                    </span>
                  </div>
                );
              })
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
            disabled={queuing || targetCount === 0}
            onClick={handleQueueBatch}
            className="px-4 py-1.5 rounded-xl btn-amber-primary text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {queuing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
            <span>
              Queue {batchLimit === 'all' ? 'All' : `Next ${batchLimit}`} ({concurrency}x)
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
