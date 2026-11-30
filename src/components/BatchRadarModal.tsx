import React, { useEffect, useState } from 'react';
import { Activity, Loader2, Play, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  fetchDailyRadarRuns,
  fetchDailyRadarSchedule,
  triggerDailyRadarNow
} from '@/services/dataService';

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
  const [schedule, setSchedule] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [triggering, setTriggering] = useState(false);

  const load = () => {
    fetchDailyRadarSchedule().then(setSchedule).catch(() => {});
    fetchDailyRadarRuns().then((r) => setRuns(r.runs || [])).catch(() => {});
  };

  useEffect(() => {
    if (!isOpen) return;
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [isOpen]);

  if (!isOpen) return null;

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

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-2xl bg-white rounded-2xl border border-amber-200 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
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

        <div className="px-6 py-4 bg-amber-50/40 border-b border-amber-100 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div>
            <div>
              Status:{' '}
              <strong className="uppercase font-mono text-amber-900">
                {schedule?.status || 'idle'}
              </strong>{' '}
              · Auto-Schedule:{' '}
              <strong>{schedule?.enabled ? `Every ${schedule.intervalHours}h` : 'Disabled'}</strong>
            </div>
            {schedule?.lastResult && (
              <div className="text-[11px] text-slate-500 mt-0.5">
                Last sweep: {schedule.lastResult.totalCompanies} companies · {schedule.lastResult.newJobsFound} new jobs ·{' '}
                {schedule.lastResult.durationSec}s
              </div>
            )}
          </div>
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
            Run Sweep Now
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 divide-y divide-slate-100 text-xs">
          {runs.length === 0 ? (
            <div className="py-10 text-center text-slate-400">No radar sweep runs recorded yet.</div>
          ) : (
            runs.map((r) => (
              <div key={r.id} className="py-3 flex items-center justify-between gap-3">
                <div>
                  <div className="font-semibold text-slate-800">
                    {r.trigger_source} · {r.total_companies} companies · {r.new_jobs_found} new jobs
                  </div>
                  <div className="text-[11px] text-slate-500">
                    Started {new Date(r.started_at).toLocaleString()}
                  </div>
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[11px] font-mono ${
                    r.status === 'completed'
                      ? 'bg-emerald-50 text-emerald-700'
                      : r.status === 'failed'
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
