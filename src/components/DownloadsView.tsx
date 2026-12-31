import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  Briefcase,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FolderDown,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch } from '@/services/apiClient';
import { deleteExportItem, fetchExportsList } from '@/services/dataService';

interface DownloadsViewProps {
  selectedClientId: string | null;
  onExportsChanged: () => void;
  onGoToJobs?: () => void;
  refreshTrigger?: number;
}

function formatDateParts(iso: string) {
  try {
    const d = new Date(iso);
    return {
      date: d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }),
      time: d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })
    };
  } catch {
    return { date: iso, time: '' };
  }
}

export const DownloadsView: React.FC<DownloadsViewProps> = ({
  selectedClientId,
  onExportsChanged,
  onGoToJobs,
  refreshTrigger = 0
}) => {
  const [exportsList, setExportsList] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [downloadingKey, setDownloadingKey] = useState<string | null>(null);
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<any | null>(null);
  const [deleting, setDeleting] = useState(false);

  const load = useCallback(
    (silent = false) => {
      if (!silent) setLoading(true);
      fetchExportsList(selectedClientId)
        .then((res) => setExportsList(res.exports || []))
        .catch(() => {})
        .finally(() => {
          if (!silent) setLoading(false);
        });
    },
    [selectedClientId]
  );

  useEffect(() => {
    load(false);
    const id = setInterval(() => load(true), 5000);
    return () => clearInterval(id);
  }, [load, refreshTrigger]);

  const filteredExports = useMemo(() => {
    if (!searchQuery.trim()) return exportsList;
    const q = searchQuery.toLowerCase();
    return exportsList.filter((ex) => {
      const name = String(ex.name || '').toLowerCase();
      const err = String(ex.error_message || '').toLowerCase();
      return name.includes(q) || err.includes(q);
    });
  }, [exportsList, searchQuery]);

  const processingCount = useMemo(
    () => exportsList.filter((e) => e.status === 'processing').length,
    [exportsList]
  );

  const handleDownload = async (ex: any, format: 'xlsx' | 'csv') => {
    if (ex.status !== 'completed') return;
    const key = `${ex.id}:${format}`;
    setDownloadingKey(key);
    try {
      const res = await apiFetch(`/api/exports/${ex.id}/download?format=${format}`);
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        let msg = `Download failed (${res.status})`;
        try {
          const parsed = JSON.parse(text);
          if (parsed?.error) msg = parsed.error;
        } catch {
          if (text) msg = text;
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const safeFilename =
        String(ex.name || 'export').replace(/[^a-zA-Z0-9._-]+/g, '_') + `.${format}`;
      a.download = safeFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success(`Downloaded ${safeFilename}`);
    } catch (err: any) {
      toast.error(err?.message || `Unable to download ${format.toUpperCase()}`);
    } finally {
      setDownloadingKey(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!confirmDeleteItem) return;
    setDeleting(true);
    try {
      await deleteExportItem(confirmDeleteItem.id);
      setExportsList((prev) => prev.filter((e) => e.id !== confirmDeleteItem.id));
      onExportsChanged();
      toast.success('Export deleted');
      setConfirmDeleteItem(null);
    } catch (err: any) {
      toast.error(err?.message || 'Delete failed');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 shadow-xs overflow-hidden">
        {/* Header & Search Controls */}
        <div className="p-4 border-b border-amber-200/60 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <FolderDown className="w-5 h-5 text-amber-600 shrink-0" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">Downloads &amp; Background Exports</h2>
              <p className="text-xs text-slate-500">
                Contact-enriched exports ready as styled Excel (.xlsx) or raw CSV
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search exports by filename or error…"
                className="w-full pl-8 pr-7 py-1.5 text-xs bg-[#F8FAFC] border border-slate-200 rounded-xl focus:outline-none focus:border-amber-500 focus:bg-white"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-slate-400 hover:text-amber-700 cursor-pointer"
                  aria-label="Clear search"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {processingCount > 0 && (
              <span className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-xs font-semibold bg-amber-100 text-amber-800 border border-amber-300">
                <Loader2 className="w-3 h-3 animate-spin text-amber-600" />
                <span>{processingCount} Exporting…</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => load(false)}
              className="px-3 py-1.5 rounded-xl btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Empty State or Table */}
        {filteredExports.length === 0 ? (
          <div className="p-14 text-center">
            <div className="w-14 h-14 mx-auto rounded-2xl bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-600 mb-3.5">
              <FolderDown className="w-7 h-7" />
            </div>
            <h3 className="text-sm font-bold text-[#1E293B]">
              {searchQuery ? 'No matching exports found' : 'No exports queued yet'}
            </h3>
            <p className="text-xs text-[#64748B] max-w-md mx-auto mt-1 mb-4">
              {searchQuery
                ? 'Try adjusting your search query.'
                : 'Select job requisitions on the Job Board and click "Export Selected". Your enriched CSV dossiers will appear here with permanent download links.'}
            </p>
            {!searchQuery && onGoToJobs && (
              <button
                type="button"
                onClick={onGoToJobs}
                className="inline-flex items-center space-x-1.5 px-4 py-2 text-xs font-bold text-white bg-[#D97706] hover:bg-amber-700 rounded-xl shadow-xs transition-colors cursor-pointer"
              >
                <Briefcase className="w-3.5 h-3.5" />
                <span>Go to Job Board</span>
              </button>
            )}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-amber-200/80 bg-[#F8FAFC] text-[10px] font-mono uppercase tracking-wider text-[#64748B] font-bold">
                  <th className="py-3 px-4">Export File</th>
                  <th className="py-3 px-3">Requisitions</th>
                  <th className="py-3 px-3">Contacts Enriched</th>
                  <th className="py-3 px-3">Created</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-amber-100/60 text-xs">
                {filteredExports.map((ex) => {
                  const isProcessing = ex.status === 'processing';
                  const isReady = ex.status === 'completed';
                  const isFailed = !isProcessing && !isReady;
                  const safeFilename =
                    String(ex.name || 'export').replace(/[^a-zA-Z0-9._-]+/g, '_');
                  const jobsCount =
                    ex.metadata?.jobs_count ?? ex.metadata?.jobCount ?? ex.row_count ?? 0;
                  const contactsCount =
                    ex.metadata?.contacts_enriched ?? ex.metadata?.contactCount ?? 0;
                  const dateInfo = formatDateParts(ex.created_at);

                  return (
                    <tr key={ex.id} className="hover:bg-amber-50/40 transition-colors">
                      <td className="py-3.5 px-4">
                        <div className="flex items-start space-x-3">
                          <div
                            className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 mt-0.5 ${
                              isReady
                                ? 'bg-emerald-100/80 text-emerald-700'
                                : isProcessing
                                ? 'bg-amber-100 text-amber-700'
                                : 'bg-red-100 text-red-700'
                            }`}
                          >
                            <FileSpreadsheet className="w-4 h-4" />
                          </div>
                          <div className="min-w-0">
                            <div className="font-semibold text-[#1E293B] truncate max-w-md">
                              {ex.name}
                            </div>
                            <div className="text-[11px] font-mono text-[#64748B] mt-0.5 truncate max-w-md">
                              {safeFilename}
                            </div>
                            {ex.error_message && (
                              <div className="text-[11px] text-red-600 mt-1 flex items-center space-x-1">
                                <AlertCircle className="w-3 h-3 shrink-0" />
                                <span>{ex.error_message}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-slate-100 text-slate-700 border border-slate-200/80">
                          <Briefcase className="w-3 h-3 mr-1 text-slate-500" />
                          {jobsCount} {jobsCount === 1 ? 'job' : 'jobs'}
                        </span>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        {isReady ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200/80">
                            <Users className="w-3 h-3 mr-1 text-amber-600" />
                            {contactsCount} enriched
                          </span>
                        ) : isProcessing ? (
                          <span className="text-xs text-slate-400 italic">Enriching…</span>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <div className="text-slate-800 font-medium">{dateInfo.date}</div>
                        <div className="text-[10px] text-slate-400 font-mono">{dateInfo.time}</div>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        {isProcessing && (
                          <span className="inline-flex items-center space-x-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-amber-100/90 text-amber-800 border border-amber-300">
                            <Loader2 className="w-3 h-3 animate-spin text-amber-600" />
                            <span>Processing</span>
                          </span>
                        )}
                        {isReady && (
                          <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                            <span>Ready</span>
                          </span>
                        )}
                        {isFailed && (
                          <span className="inline-flex items-center space-x-1 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-red-100 text-red-800 border border-red-300">
                            <AlertCircle className="w-3 h-3 text-red-600" />
                            <span>Failed</span>
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-1.5">
                          {isReady && (
                            <>
                              <button
                                type="button"
                                onClick={() => handleDownload(ex, 'xlsx')}
                                disabled={downloadingKey === `${ex.id}:xlsx`}
                                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-[#D97706] hover:bg-amber-700 shadow-2xs transition-all cursor-pointer disabled:opacity-50"
                                title="Download formatted Excel workbook"
                              >
                                {downloadingKey === `${ex.id}:xlsx` ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>XLSX…</span>
                                  </>
                                ) : (
                                  <>
                                    <FileSpreadsheet className="w-3.5 h-3.5" />
                                    <span>XLSX</span>
                                  </>
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDownload(ex, 'csv')}
                                disabled={downloadingKey === `${ex.id}:csv`}
                                className="inline-flex items-center space-x-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200/90 transition-all cursor-pointer disabled:opacity-50"
                                title="Download plain CSV for outreach tools"
                              >
                                {downloadingKey === `${ex.id}:csv` ? (
                                  <>
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                    <span>CSV…</span>
                                  </>
                                ) : (
                                  <>
                                    <Download className="w-3.5 h-3.5" />
                                    <span>CSV</span>
                                  </>
                                )}
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteItem(ex)}
                            className="p-2 rounded-lg border border-slate-200 text-slate-400 hover:text-red-600 hover:bg-red-50 cursor-pointer"
                            title="Delete export"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Delete Confirmation Dialog */}
      {confirmDeleteItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
          <div className="w-full max-w-md bg-white rounded-2xl border border-amber-200 shadow-2xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-200 flex items-center justify-center text-red-600 shrink-0">
                <Trash2 className="w-5 h-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-slate-900">Delete Export?</h3>
                <p className="text-xs text-slate-500 mt-1">
                  Remove <strong className="text-slate-800">{confirmDeleteItem.name}</strong> permanently from
                  export history?
                </p>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                disabled={deleting}
                onClick={() => setConfirmDeleteItem(null)}
                className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={deleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
              >
                {deleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete Export</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
