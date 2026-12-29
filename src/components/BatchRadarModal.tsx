import React, { useCallback, useEffect, useState } from 'react';
import { Activity, AlertTriangle, Loader2, Play, RotateCcw, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiJson } from '@/services/apiClient';
import {
  fetchDailyRadarRuns,
  fetchDailyRadarSchedule,
  recoverDailyRadarLock,
  triggerDailyRadarNow
} from '@/services/dataService';
import type { DailyRadarSchedule, RadarSweepRun } from '@shared/types';

interface BatchRadarModalProps {
  isOpen: boolean;
  onClose: () => void;
  onSweepStarted: () => void;
}

export const BatchRadarModal: React.FC<BatchRadarModalProps> = ({
  isOpen,
  onClose,
  onSweepStarted
}) => {
  const [schedule, setSchedule] = useState<DailyRadarSchedule | null>(null);
  const [runs, setRuns] = useState<RadarSweepRun[]>([]);
  const [autoWorkerEnabled, setAutoWorkerEnabled] = useState<boolean | null>(null);
  const [triggering, setTriggering] = useState(false);
  const [recovering, setRecovering] = useState(false);

  const load = useCallback(() => {
    fetchDailyRadarSchedule()
      .then((s) => setSchedule(s as DailyRadarSchedule))
      .catch(() => {});
    fetchDailyRadarRuns()
      .then((r) => setRuns((r.runs || []) as RadarSweepRun[]))
      .catch(() => {});
    apiJson<{ autoWorkerEnabled?: boolean }>('/api/health')
      .then((h) => setAutoWorkerEnabled(h.autoWorkerEnabled ?? null))
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [isOpen, load]);

  if (!isOpen) return null;

  const latestRun = runs[0];
  const isRunning = schedule?.status === 'running' || latestRun?.status === 'running';
  const latestRunAgeMin = latestRun?.started_at
    ? Math.floor((Date.now() - Date.parse(latestRun.started_at)) / 60_000)
    : 0;
  // Only flag stale if no run row exists while locked, or the active run has exceeded 10 minutes
  const looksStale = Boolean(
    isRunning && ((!latestRun && schedule?.status === 'running') || (latestRun?.status === 'running' && latestRunAgeMin >= 10))
  );

  const batchPercent =
    latestRun && latestRun.batches_total > 0
      ? Math.min(100, Math.round((latestRun.batches_done / latestRun.batches_total) * 100))
      : 0;

  const handleRunNow = async () => {
    setTriggering(true);
    try {
      await triggerDailyRadarNow({ concurrency: 15 });
      toast.success('Daily Radar sweep triggered on server');
      load();
      onSweepStarted();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to trigger sweep');
    } finally {
      setTriggering(false);
    }
  };

  const handleRecoverLock = async () => {
    setRecovering(true);
    try {
      const res = await recoverDailyRadarLock();
      toast.success(res.message || 'Radar sweep lock reset to idle');
      load();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to reset radar lock');
    } finally {
      setRecovering(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-2xl bg-white rounded-2xl border border-amber-200 shadow-2xl overflow-hidden flex flex-col max-h-[88vh]">
        <div className="px-6 py-4 border-b border-amber-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-amber-600" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">Daily Radar Sweep Control</h2>
              <p className="text-[11px] text-slate-500">
                50-ID concurrent LinkedIn surveillance + Stage 2 AI classification &amp; LeadOcean roster
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Auto-worker disabled warning */}
        {autoWorkerEnabled === false && (
          <div className="px-6 py-3 bg-red-50 border-b border-red-200 flex items-start gap-2.5 text-xs text-red-900">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <strong>Automatic Scheduler Worker Disabled:</strong> Server{' '}
              <code className="font-mono bg-white px-1 py-0.5 rounded border border-red-200">
                AUTO_RADAR_WORKER_ENABLED=false
              </code>
              . Scheduled sweeps will not run automatically until enabled; manual sweeps still work below.
            </div>
          </div>
        )}

        {/* Schedule & Action Strip */}
        <div className="px-6 py-4 bg-amber-50/40 border-b border-amber-100 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="space-y-0.5">
            <div>
              Status:{' '}
              <strong className="uppercase font-mono text-amber-900">
                {schedule?.status || 'idle'}
              </strong>{' '}
              · Auto-Schedule:{' '}
              <strong>{schedule?.enabled ? `Every ${schedule.intervalHours}h` : 'Paused'}</strong>
              {schedule?.nextRunAt && schedule?.enabled && (
                <span className="text-slate-500">
                  {' '}
                  · Next: {new Date(schedule.nextRunAt).toLocaleString()}
                </span>
              )}
            </div>
            {schedule?.lastResult && (
              <div className="text-[11px] text-slate-500">
                Last sweep: {schedule.lastResult.totalCompanies.toLocaleString()} companies ·{' '}
                {schedule.lastResult.newJobsFound.toLocaleString()} new jobs · {schedule.lastResult.errorsCount} errors ·{' '}
                {schedule.lastResult.durationSec}s
              </div>
            )}
          </div>

          <div className="flex items-center gap-2">
            {looksStale && (
              <button
                type="button"
                disabled={recovering}
                onClick={handleRecoverLock}
                className="px-3 py-2 rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-800 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                title="Reset a crashed or stale running lock back to idle"
              >
                {recovering ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RotateCcw className="w-3.5 h-3.5" />
                )}
                <span>Reset Stuck Lock</span>
              </button>
            )}
            <button
              type="button"
              disabled={triggering || schedule?.status === 'running'}
              onClick={handleRunNow}
              className="px-4 py-2 rounded-xl btn-amber-primary text-xs flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
            >
              {triggering || schedule?.status === 'running' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Play className="w-3.5 h-3.5" />
              )}
              <span>Run Sweep Now</span>
            </button>
          </div>
        </div>

        {/* Live Sweep Counters & Progress Bar */}
        {latestRun && (
          <div className="px-6 py-3.5 border-b border-amber-100 bg-white space-y-2.5 text-xs">
            <div className="grid grid-cols-4 gap-2">
              <div className="bg-[#F8FAFC] border border-amber-200/80 rounded-xl p-2 text-center">
                <div className="text-sm font-bold font-mono text-slate-900">
                  {latestRun.batches_done} / {latestRun.batches_total || '—'}
                </div>
                <div className="text-[10px] text-slate-500 font-semibold">Batches</div>
              </div>
              <div className="bg-[#F8FAFC] border border-amber-200/80 rounded-xl p-2 text-center">
                <div className="text-sm font-bold font-mono text-slate-900">
                  {(latestRun.total_companies || 0).toLocaleString()}
                </div>
                <div className="text-[10px] text-slate-500 font-semibold">Companies</div>
              </div>
              <div className="bg-[#FFFBEB] border border-[#FDE68A] rounded-xl p-2 text-center">
                <div className="text-sm font-bold font-mono text-[#D97706]">
                  {(latestRun.new_jobs_found || 0).toLocaleString()}
                </div>
                <div className="text-[10px] text-[#D97706] font-semibold">New Jobs</div>
              </div>
              <div className="bg-[#F8FAFC] border border-amber-200/80 rounded-xl p-2 text-center">
                <div className="text-sm font-bold font-mono text-slate-700">
                  {(latestRun.errors_count || 0).toLocaleString()}
                </div>
                <div className="text-[10px] text-slate-500 font-semibold">Errors</div>
              </div>
            </div>

            {latestRun.status === 'running' && (
              <div className="space-y-1">
                <div className="flex justify-between text-[11px] font-mono text-slate-500 font-semibold">
                  <span>Active Sweep Progress ({latestRun.trigger_source})</span>
                  <span>{batchPercent}%</span>
                </div>
                <div className="w-full h-2 bg-slate-100 rounded-full overflow-hidden border border-amber-200/80">
                  <div
                    className="h-full bg-[#D97706] transition-all duration-300 rounded-full"
                    style={{ width: `${batchPercent}%` }}
                  />
                </div>
              </div>
            )}
          </div>
        )}

        {/* Recent Sweep History */}
        <div className="flex-1 overflow-y-auto p-4 divide-y divide-slate-100 text-xs">
          {runs.length === 0 ? (
            <div className="py-10 text-center text-slate-400">No radar sweep runs recorded yet.</div>
          ) : (
            runs.map((r) => (
              <div key={r.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-800">
                    {r.trigger_source} · {r.total_companies} companies · {r.new_jobs_found} new jobs
                    {r.batches_total > 0 && (
                      <span className="text-slate-500 font-mono font-normal">
                        {' '}
                        ({r.batches_done}/{r.batches_total} batches)
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Started {new Date(r.started_at).toLocaleString()}
                    {r.finished_at && ` · Finished ${new Date(r.finished_at).toLocaleTimeString()}`}
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[11px] font-mono ${
                    r.status === 'completed'
                      ? 'bg-emerald-50 text-emerald-700'
                      : r.status === 'failed' || r.status === 'cancelled'
                      ? 'bg-red-50 text-red-700'
                      : 'bg-amber-50 text-amber-800'
                  }`}
                >
                  {r.status}
                </span>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
