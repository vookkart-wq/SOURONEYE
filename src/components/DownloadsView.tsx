import React, { useEffect, useState } from 'react';
import { Download, FolderDown, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { deleteExportItem, fetchExportsList } from '@/services/dataService';

interface DownloadsViewProps {
  selectedClientId: string | null;
  onExportsChanged: () => void;
}

export const DownloadsView: React.FC<DownloadsViewProps> = ({
  selectedClientId,
  onExportsChanged
}) => {
  const [exports, setExports] = useState<any[]>([]);
  const [loading, setLoading] = useState(false);

  const load = () => {
    setLoading(true);
    fetchExportsList(selectedClientId)
      .then((res) => setExports(res.exports || []))
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
    const id = setInterval(load, 5000);
    return () => clearInterval(id);
  }, [selectedClientId]);

  const handleDelete = async (id: string) => {
    try {
      await deleteExportItem(id);
      setExports((prev) => prev.filter((e) => e.id !== id));
      onExportsChanged();
      toast.success('Export deleted');
    } catch (err: any) {
      toast.error(err?.message || 'Delete failed');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <FolderDown className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">Downloads &amp; Background Exports</h2>
            <p className="text-xs text-slate-500">Permanent CSV dossiers generated on the server</p>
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

      <div className="bg-white rounded-2xl border border-amber-200/80 divide-y divide-slate-100 text-xs">
        {exports.length === 0 ? (
          <div className="py-16 text-center text-slate-400">
            No exports yet. Select jobs in the Job Board and click "Export CSV".
          </div>
        ) : (
          exports.map((ex) => (
            <div key={ex.id} className="p-4 flex items-center justify-between gap-4">
              <div>
                <div className="font-bold text-slate-900">{ex.name}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">
                  {ex.row_count} rows · {new Date(ex.created_at).toLocaleString()}
                </div>
              </div>
              <div className="flex items-center gap-2">
                {ex.status === 'processing' ? (
                  <span className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 flex items-center gap-1.5">
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    Processing
                  </span>
                ) : ex.status === 'completed' ? (
                  <a
                    href={`/api/exports/${ex.id}/download`}
                    className="px-3 py-1.5 rounded-lg btn-amber-primary flex items-center gap-1.5"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download CSV
                  </a>
                ) : (
                  <span className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700">Failed</span>
                )}
                <button
                  type="button"
                  onClick={() => handleDelete(ex.id)}
                  className="p-2 rounded-lg border border-slate-200 text-slate-400 hover:text-red-600 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
};
