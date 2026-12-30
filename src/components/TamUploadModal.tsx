import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, FileSpreadsheet, Loader2, RotateCcw, UploadCloud, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiFetch, apiJson } from '@/services/apiClient';
import type { Client } from '@shared/types';

interface TamUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  clients: Client[];
  defaultClientId: string | null;
  onSuccess: () => void;
}

interface TamImportStatus {
  id: string;
  filename: string;
  file_size_bytes: number;
  bytes_received: number;
  status: 'uploading' | 'queued' | 'processing' | 'completed' | 'failed';
  processed_rows: number;
  total_rows: number;
  created_count: number;
  reused_count: number;
  linked_count: number;
  skipped_blacklisted: number;
  skipped_invalid: number;
  error_message?: string | null;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export const TamUploadModal: React.FC<TamUploadModalProps> = ({
  isOpen,
  onClose,
  clients,
  defaultClientId,
  onSuccess
}) => {
  const [targetClientId, setTargetClientId] = useState<string>(defaultClientId || clients[0]?.id || '');
  const [file, setFile] = useState<File | null>(null);
  const [phase, setPhase] = useState<'idle' | 'uploading' | 'processing' | 'completed' | 'failed'>('idle');
  const [uploadBytes, setUploadBytes] = useState({ sent: 0, total: 0 });
  const [activeImport, setActiveImport] = useState<TamImportStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (pollTimerRef.current) clearInterval(pollTimerRef.current);
    };
  }, []);

  if (!isOpen) return null;

  const stopPolling = () => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const handleReset = () => {
    stopPolling();
    setFile(null);
    setPhase('idle');
    setUploadBytes({ sent: 0, total: 0 });
    setActiveImport(null);
    setErrorMessage(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const startPollingImport = (uploadId: string) => {
    stopPolling();
    const tick = async () => {
      try {
        const res = await apiJson<{ import: TamImportStatus }>(`/api/tam/uploads/${uploadId}`);
        const imp = res.import;
        setActiveImport(imp);
        if (imp.status === 'completed') {
          stopPolling();
          setPhase('completed');
          onSuccess();
          toast.success(
            `Import complete: ${imp.created_count.toLocaleString()} new, ${imp.reused_count.toLocaleString()} reused`
          );
        } else if (imp.status === 'failed') {
          stopPolling();
          setPhase('failed');
          setErrorMessage(imp.error_message || 'Server import failed');
          toast.error(imp.error_message || 'Server import failed');
        }
      } catch {
        // non-blocking transient poll blip
      }
    };
    tick();
    pollTimerRef.current = setInterval(tick, 2000);
  };

  const handleUpload = async () => {
    if (!file) {
      toast.error('Please select a CSV file');
      return;
    }

    setPhase('uploading');
    setErrorMessage(null);
    setUploadBytes({ sent: 0, total: file.size });
    setActiveImport(null);

    try {
      const initRes = await apiJson<{
        success: boolean;
        uploadId: string;
        chunkSizeBytes?: number;
      }>('/api/tam/uploads/init', {
        method: 'POST',
        body: JSON.stringify({
          clientId: targetClientId || null,
          filename: file.name,
          fileSizeBytes: file.size
        })
      });

      const uploadId = initRes.uploadId;
      const chunkSize = initRes.chunkSizeBytes || 8 * 1024 * 1024;
      let offset = 0;

      while (offset < file.size) {
        const slice = file.slice(offset, offset + chunkSize);
        const res = await apiFetch(`/api/tam/uploads/${uploadId}/chunk`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/octet-stream' },
          body: slice
        });
        if (!res.ok) {
          const text = await res.text();
          let msg = `Chunk upload failed (HTTP ${res.status})`;
          try {
            msg = JSON.parse(text)?.error || msg;
          } catch {}
          throw new Error(msg);
        }
        offset += slice.size;
        setUploadBytes({ sent: offset, total: file.size });
      }

      await apiJson(`/api/tam/uploads/${uploadId}/complete`, { method: 'POST' });
      setPhase('processing');
      toast.success('File uploaded — server is importing via Postgres COPY (safe to close this window)');
      startPollingImport(uploadId);
    } catch (err: any) {
      setPhase('failed');
      setErrorMessage(err?.message || 'TAM upload failed');
      toast.error(err?.message || 'TAM upload failed');
    }
  };

  const uploadPercent =
    uploadBytes.total > 0 ? Math.min(100, Math.round((uploadBytes.sent / uploadBytes.total) * 100)) : 0;
  const isBusy = phase === 'uploading' || phase === 'processing';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-xs p-4">
      <div className="w-full max-w-lg bg-white rounded-2xl border border-amber-200 shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-amber-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <UploadCloud className="w-5 h-5 text-amber-600" />
            <h2 className="text-sm font-bold text-slate-900">Upload Target Account List (CSV)</h2>
          </div>
          <button
            type="button"
            onClick={() => {
              stopPolling();
              onClose();
            }}
            className="text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {clients.length > 0 && (
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Target Client Workspace</label>
              <select
                value={targetClientId}
                onChange={(e) => setTargetClientId(e.target.value)}
                disabled={isBusy}
                className="w-full rounded-xl border border-amber-200 px-3 py-2 text-xs bg-white disabled:opacity-60"
              >
                <option value="">Master Pool Only (No Client Link)</option>
                {clients.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <div
            onClick={() => !isBusy && fileInputRef.current?.click()}
            className={`border-2 border-dashed border-amber-300 rounded-2xl p-6 text-center transition-colors ${
              isBusy ? 'bg-amber-50/30 opacity-75 cursor-default' : 'cursor-pointer hover:bg-amber-50/50'
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                setFile(e.target.files?.[0] || null);
                setPhase('idle');
                setActiveImport(null);
                setErrorMessage(null);
              }}
            />
            <FileSpreadsheet className="w-8 h-8 text-amber-600 mx-auto mb-2" />
            {file ? (
              <div className="text-xs">
                <div className="font-bold text-slate-900">{file.name}</div>
                <div className="text-slate-500">{formatBytes(file.size)} selected</div>
              </div>
            ) : (
              <div className="text-xs text-slate-600">
                <span className="font-semibold text-amber-700">Click to select CSV</span> (supports 100k–10M rows)
                <div className="text-[11px] text-slate-400 mt-1">
                  Streamed straight to server + bulk Postgres COPY (never crashes your browser)
                </div>
              </div>
            )}
          </div>

          {phase === 'uploading' && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 space-y-2 text-xs">
              <div className="flex justify-between font-mono text-amber-900">
                <span className="flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Uploading file to server…
                </span>
                <span>
                  {formatBytes(uploadBytes.sent)} / {formatBytes(uploadBytes.total)} ({uploadPercent}%)
                </span>
              </div>
              <div className="w-full h-2 bg-amber-100 rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-600 transition-all duration-200"
                  style={{ width: `${uploadPercent}%` }}
                />
              </div>
              <div className="text-[11px] text-amber-800">Keep this window open until upload reaches 100%.</div>
            </div>
          )}

          {phase === 'processing' && (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3.5 space-y-2 text-xs">
              <div className="flex items-center justify-between font-mono text-amber-900">
                <span className="flex items-center gap-1.5 font-semibold">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  {activeImport?.status === 'queued'
                    ? 'Queued on server worker…'
                    : 'Streaming into Postgres via COPY…'}
                </span>
                <span>{(activeImport?.processed_rows || 0).toLocaleString()} rows</span>
              </div>
              <div className="text-[11px] text-amber-800">
                File upload is complete! <strong>Safe to close this window</strong> — the server will finish importing
                and enriching in the background.
              </div>
            </div>
          )}

          {phase === 'failed' && errorMessage && (
            <div className="rounded-xl bg-red-50 border border-red-200 p-3 text-xs text-red-800">
              {errorMessage}
            </div>
          )}

          {phase === 'completed' && activeImport && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3.5 space-y-2 text-xs text-emerald-900">
              <div className="flex items-center gap-1.5 font-bold">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <span>Import Complete — {activeImport.total_rows.toLocaleString()} rows processed</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[11px]">
                <div>Created (New): {activeImport.created_count.toLocaleString()}</div>
                <div>Reused (Free): {activeImport.reused_count.toLocaleString()}</div>
                <div>Linked to Client: {activeImport.linked_count.toLocaleString()}</div>
                <div>Skipped (404/Invalid): {(activeImport.skipped_blacklisted + activeImport.skipped_invalid).toLocaleString()}</div>
              </div>
              <div className="text-[11px] text-emerald-800">
                New companies enter the direct enrichment queue automatically — zero browser wait.
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2">
            {phase === 'completed' || phase === 'failed' ? (
              <>
                <button
                  type="button"
                  onClick={handleReset}
                  className="px-4 py-2 rounded-xl border border-amber-200 text-xs font-semibold text-amber-800 hover:bg-amber-50 flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Upload Another CSV</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    stopPolling();
                    onClose();
                  }}
                  className="px-4 py-2 rounded-xl btn-amber-primary text-xs cursor-pointer"
                >
                  Done
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => {
                    stopPolling();
                    onClose();
                  }}
                  className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  {phase === 'processing' ? 'Run in Background' : 'Cancel'}
                </button>
                <button
                  type="button"
                  disabled={!file || isBusy}
                  onClick={handleUpload}
                  className="px-4 py-2 rounded-xl btn-amber-primary text-xs flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
                >
                  {isBusy ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
                  <span>
                    {phase === 'uploading'
                      ? `Uploading ${uploadPercent}%…`
                      : phase === 'processing'
                      ? 'Importing on Server…'
                      : 'Upload & Import'}
                  </span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
