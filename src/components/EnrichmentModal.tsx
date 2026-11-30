import React, { useEffect, useState } from 'react';
import { Activity, Loader2, Play, RefreshCw, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiJson } from '@/services/apiClient';

interface EnrichmentModalProps {
  isOpen: boolean;
  onClose: () => void;
  selectedClientId: string | null;
  onUpdated: () => void;
}

export const EnrichmentModal: React.FC<EnrichmentModalProps> = ({
  isOpen,
  onClose,
  selectedClientId,
  onUpdated
}) => {
  const [jobs, setJobs] = useState<any[]>([]);
  const [pendingCompanies, setPendingCompanies] = useState(0);
  const [loading, setLoading] = useState(false);
  const [queuing, setQueuing] = useState(false);

  const load = () => {
    setLoading(true);
    const qs = selectedClientId ? `?clientId=${encodeURIComponent(selectedClientId)}` : '';
    apiJson<{ jobs: any[]; pendingCompanies: number }>(`/api/tam/jobs${qs}`)
      .then((res) => {
        setJobs(res.jobs || []);
        setPendingCompanies(res.pendingCompanies || 0);
      })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    if (!isOpen) return;
    load();
    const id = setInterval(load, 4000);
    return () => clearInterval(id);
  }, [isOpen, selectedClientId]);

  if (!isOpen) return null;

  const handleQueuePending = async (includeFailed: boolean) => {
    setQueuing(true);
    try {
      const res = await apiJson<{ queued: number }>('/api/companies/enrich-pending', {
        method: 'POST',
        body: JSON.stringify({ limit: 50, includeFailed })
      });
      toast.success(`Queued ${res.queued} companies for server worker`);
      load();
      onUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to queue companies');
    } finally {
      setQueuing(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-2xl bg-white rounded-2xl border border-amber-200 shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-6 py-4 border-b border-amber-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="w-5 h-5 text-amber-600" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">Server Enrichment Queue</h2>
              <p className="text-[11px] text-slate-500">
                Runs on the background worker — safe to close this window anytime
              </p>
            </div>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="px-6 py-3 bg-amber-50/50 border-b border-amber-100 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-semibold text-amber-950">
            Pending / Enriching Companies: <span className="font-mono">{pendingCompanies}</span>
          </span>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={queuing}
              onClick={() => handleQueuePending(false)}
              className="px-3 py-1.5 rounded-lg btn-amber-primary text-xs flex items-center gap-1.5 cursor-pointer"
            >
              {queuing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              Queue Pending (50)
            </button>
            <button
              type="button"
              disabled={queuing}
              onClick={() => handleQueuePending(true)}
              className="px-3 py-1.5 rounded-lg btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Retry Failed
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-y-auto p-4 divide-y divide-slate-100 text-xs">
          {loading && jobs.length === 0 ? (
            <div className="py-10 text-center text-slate-400">Loading worker queue…</div>
          ) : jobs.length === 0 ? (
            <div className="py-10 text-center text-slate-400">No recent background jobs.</div>
          ) : (
            jobs.map((j) => (
              <div key={j.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-semibold text-slate-800">{j.job_type}</div>
                  {j.error_message && <div className="text-[11px] text-red-600 truncate">{j.error_message}</div>}
                </div>
                <span
                  className={`px-2 py-0.5 rounded text-[11px] font-mono ${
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
            ))
          )}
        </div>
      </div>
    </div>
  );
};
