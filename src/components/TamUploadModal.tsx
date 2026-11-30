import React, { useState } from 'react';
import Papa from 'papaparse';
import { CheckCircle2, FileSpreadsheet, Loader2, UploadCloud, X } from 'lucide-react';
import { toast } from 'sonner';
import { apiJson } from '@/services/apiClient';
import type { Client } from '@shared/types';

interface TamUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  clients: Client[];
  defaultClientId: string | null;
  onSuccess: () => void;
}

function detectColumns(headers: string[]) {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
  let nameCol: string | undefined;
  let domainCol: string | undefined;
  let linkedinCol: string | undefined;
  let headcountCol: string | undefined;

  for (const h of headers) {
    const nh = norm(h);
    if (!linkedinCol && (nh.includes('linkedin') || nh.includes('companylinkedin'))) linkedinCol = h;
    else if (!domainCol && (nh.includes('domain') || nh.includes('website') || nh === 'url' || nh === 'web'))
      domainCol = h;
    else if (!headcountCol && (nh.includes('employee') || nh.includes('headcount') || nh.includes('size')))
      headcountCol = h;
    else if (!nameCol && (nh.includes('company') || nh.includes('name') || nh.includes('organization'))) nameCol = h;
  }
  return { nameCol, domainCol, linkedinCol, headcountCol };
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
  const [submitting, setSubmitting] = useState(false);
  const [progress, setProgress] = useState({ sent: 0, total: 0, existingLinked: 0, newQueued: 0 });
  const [doneSummary, setDoneSummary] = useState<{ existingLinked: number; newQueued: number; total: number } | null>(
    null
  );

  if (!isOpen) return null;

  const handleUpload = async () => {
    if (!file) {
      toast.error('Please select a CSV file');
      return;
    }

    setSubmitting(true);
    setDoneSummary(null);
    try {
      const parsed = await new Promise<Papa.ParseResult<Record<string, string>>>((resolve, reject) => {
        Papa.parse(file, {
          header: true,
          skipEmptyLines: true,
          complete: resolve,
          error: reject
        });
      });

      const rows = parsed.data || [];
      if (rows.length === 0) {
        toast.error('CSV file is empty');
        setSubmitting(false);
        return;
      }

      const headers = parsed.meta.fields || Object.keys(rows[0] || {});
      const cols = detectColumns(headers);

      const mapped = rows.map((r) => ({
        name: cols.nameCol ? r[cols.nameCol] : r.Company || r.name || '',
        domain: cols.domainCol ? r[cols.domainCol] : r.Domain || r.domain || r.website || '',
        linkedin_url: cols.linkedinCol ? r[cols.linkedinCol] : r.LinkedIn || r.linkedin_url || '',
        employee_range: cols.headcountCol ? r[cols.headcountCol] : r.Employees || r.employee_range || ''
      }));

      const CHUNK = 2000;
      let existingLinked = 0;
      let newQueued = 0;
      setProgress({ sent: 0, total: mapped.length, existingLinked: 0, newQueued: 0 });

      for (let i = 0; i < mapped.length; i += CHUNK) {
        const slice = mapped.slice(i, i + CHUNK);
        const res = await apiJson<{ existingLinked: number; newQueued: number }>('/api/tam/ingest', {
          method: 'POST',
          body: JSON.stringify({
            clientId: targetClientId || null,
            rows: slice
          })
        });
        existingLinked += res.existingLinked || 0;
        newQueued += res.newQueued || 0;
        setProgress({
          sent: Math.min(i + CHUNK, mapped.length),
          total: mapped.length,
          existingLinked,
          newQueued
        });
      }

      setDoneSummary({ existingLinked, newQueued, total: mapped.length });
      toast.success(`TAM ingested: ${existingLinked} instant links, ${newQueued} queued for background enrichment.`);
      onSuccess();
    } catch (err: any) {
      toast.error(err?.message || 'TAM upload failed');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
      <div className="w-full max-w-xl bg-white rounded-2xl border border-amber-200 shadow-2xl overflow-hidden">
        <div className="px-6 py-4 border-b border-amber-100 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <UploadCloud className="w-5 h-5 text-amber-600" />
            <h2 className="text-sm font-bold text-slate-900">Upload Target Account Market (TAM CSV)</h2>
          </div>
          <button type="button" onClick={onClose} className="text-slate-400 hover:text-slate-700 cursor-pointer">
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4 text-xs">
          <div className="rounded-xl bg-amber-50/70 border border-amber-200 p-3.5 text-amber-950 leading-relaxed">
            <strong>1-Step Smart Ingestion:</strong> Companies already in the Master Database are linked to this client
            <strong> instantly at 0 scraping cost</strong>. Only brand-new companies are queued automatically on the
            server for LinkedIn enrichment &amp; job scanning.
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1.5">Assign to Client Workspace</label>
            <select
              value={targetClientId}
              onChange={(e) => setTargetClientId(e.target.value)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-amber-500"
            >
              <option value="">Master Pool Only (No Client Link)</option>
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          <label className="block border-2 border-dashed border-amber-300 hover:border-amber-500 rounded-2xl p-6 text-center cursor-pointer bg-amber-50/20">
            <input
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              onChange={(e) => {
                setFile(e.target.files?.[0] || null);
                setDoneSummary(null);
              }}
            />
            <FileSpreadsheet className="w-8 h-8 text-amber-600 mx-auto mb-2" />
            <div className="font-semibold text-slate-800">
              {file ? file.name : 'Click to select CSV (Company Name, Domain, LinkedIn URL)'}
            </div>
            <div className="text-[11px] text-slate-500 mt-1">
              {file ? `${(file.size / 1024).toFixed(1)} KB ready` : 'Columns are detected automatically'}
            </div>
          </label>

          {submitting && (
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1.5">
              <div className="flex items-center justify-between font-medium text-slate-700">
                <span className="flex items-center gap-1.5">
                  <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600" />
                  Uploading &amp; deduplicating…
                </span>
                <span className="font-mono">
                  {progress.sent.toLocaleString()} / {progress.total.toLocaleString()}
                </span>
              </div>
              <div className="text-[11px] text-slate-500">
                Instant matches: {progress.existingLinked} · New queued: {progress.newQueued}
              </div>
            </div>
          )}

          {doneSummary && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-4 flex items-start gap-2.5 text-emerald-900">
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
              <div>
                <div className="font-bold">TAM Import Complete ({doneSummary.total.toLocaleString()} rows)</div>
                <div className="mt-1">
                  <strong>{doneSummary.existingLinked.toLocaleString()}</strong> existing companies linked instantly ·{' '}
                  <strong>{doneSummary.newQueued.toLocaleString()}</strong> new companies queued for server worker.
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-4 bg-slate-50 border-t border-slate-100 flex justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 cursor-pointer"
          >
            Close
          </button>
          <button
            type="button"
            disabled={!file || submitting}
            onClick={handleUpload}
            className="px-4 py-2 rounded-xl btn-amber-primary text-xs flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UploadCloud className="w-3.5 h-3.5" />}
            Ingest TAM
          </button>
        </div>
      </div>
    </div>
  );
};
