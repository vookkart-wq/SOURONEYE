import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Copy,
  Kanban,
  Search,
  Sparkles,
  StickyNote,
  Trash2
} from 'lucide-react';
import { toast } from 'sonner';
import type { Person, PipelineLead } from '@shared/types';
import {
  PIPELINE_STAGES,
  deletePipelineLead,
  fetchPipelineLeads,
  updateLeadNotes,
  updateLeadStage
} from '@/services/dataService';
import { copyToClipboard } from '@/lib/clipboard';

interface PipelineBoardProps {
  selectedClientId: string | null;
  onOpenDossier: (person: Person) => void;
  onOpenOutreach: (jobId: string | null, personId: string) => void;
  onCountChange: () => void;
}

export const PipelineBoard: React.FC<PipelineBoardProps> = ({
  selectedClientId,
  onOpenDossier,
  onOpenOutreach,
  onCountChange
}) => {
  const [leads, setLeads] = useState<PipelineLead[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState('');

  const load = () => {
    setLoading(true);
    fetchPipelineLeads(selectedClientId, search)
      .then(setLeads)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, [selectedClientId, search]);

  const handleMoveStage = async (lead: PipelineLead, dir: -1 | 1) => {
    const idx = PIPELINE_STAGES.findIndex((s) => s.key === lead.stage);
    const next = PIPELINE_STAGES[idx + dir];
    if (!next) return;
    setLeads((prev) => prev.map((l) => (l.id === lead.id ? { ...l, stage: next.key } : l)));
    try {
      await updateLeadStage(lead.id, next.key);
      toast.success(`Moved to ${next.label}`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update stage');
      load();
    }
  };

  const handleSaveNote = async (leadId: string) => {
    try {
      await updateLeadNotes(leadId, noteDraft);
      setLeads((prev) => prev.map((l) => (l.id === leadId ? { ...l, notes: noteDraft } : l)));
      setEditingNoteId(null);
      toast.success('Notes saved');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save notes');
    }
  };

  const handleDelete = async (leadId: string) => {
    try {
      await deletePipelineLead(leadId);
      setLeads((prev) => prev.filter((l) => l.id !== leadId));
      onCountChange();
      toast.success('Removed from pipeline');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to delete lead');
    }
  };

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-amber-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Kanban className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">Recruitment CRM Pipeline</h2>
            <p className="text-xs text-slate-500">{leads.length} active decision-makers across 7 stages</p>
          </div>
        </div>
        <div className="relative w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Filter leads…"
            className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
          />
        </div>
      </div>

      {loading ? (
        <div className="py-16 text-center text-xs text-slate-400">Loading pipeline…</div>
      ) : (
        <div className="flex gap-4 overflow-x-auto pb-4">
          {PIPELINE_STAGES.map((stage, sIdx) => {
            const items = leads.filter((l) => l.stage === stage.key);
            return (
              <div
                key={stage.key}
                className={`w-72 shrink-0 rounded-2xl border ${stage.borderColor} ${stage.columnBg} p-3 flex flex-col gap-3 min-h-[420px]`}
              >
                <div className="flex items-center justify-between px-1">
                  <div className="flex items-center gap-2">
                    <span className={`w-2 h-2 rounded-full ${stage.dotColor}`} />
                    <span className="text-xs font-bold text-slate-800">{stage.label}</span>
                  </div>
                  <span className="px-2 py-0.5 rounded-full bg-white border border-amber-200 text-[10px] font-mono font-bold text-amber-900">
                    {items.length}
                  </span>
                </div>

                <div className="space-y-2.5 flex-1">
                  {items.map((lead) => (
                    <div
                      key={lead.id}
                      className="bg-white rounded-xl border border-amber-200/80 p-3 shadow-2xs space-y-2 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() =>
                            onOpenDossier({
                              id: lead.person_id,
                              company_id: lead.company_id || '',
                              company_name: lead.company_name,
                              company_domain: lead.company_domain,
                              full_name: lead.full_name,
                              first_name: lead.first_name,
                              last_name: lead.last_name,
                              title: lead.title || '',
                              work_email: lead.work_email,
                              email_status: lead.email_status,
                              phone: lead.phone,
                              linkedin_url: lead.linkedin_url,
                              created_at: lead.unlocked_at
                            })
                          }
                          className="font-bold text-slate-900 hover:text-amber-700 text-left cursor-pointer"
                        >
                          {lead.full_name}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDelete(lead.id)}
                          className="text-slate-300 hover:text-red-500 cursor-pointer"
                          title="Remove from pipeline"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>

                      <div className="text-[11px] text-slate-600">{lead.title}</div>
                      <div className="text-[11px] font-semibold text-amber-800">{lead.company_name}</div>

                      {lead.work_email && (
                        <button
                          type="button"
                          onClick={async () => {
                            const ok = await copyToClipboard(lead.work_email!);
                            if (ok) toast.success('Email copied');
                          }}
                          className="w-full px-2 py-1 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono text-[10px] flex items-center justify-between cursor-pointer"
                        >
                          <span className="truncate">{lead.work_email}</span>
                          <Copy className="w-3 h-3 shrink-0" />
                        </button>
                      )}

                      {editingNoteId === lead.id ? (
                        <div className="space-y-1.5">
                          <textarea
                            rows={2}
                            value={noteDraft}
                            onChange={(e) => setNoteDraft(e.target.value)}
                            className="w-full p-2 text-[11px] border border-amber-300 rounded-lg"
                          />
                          <div className="flex justify-end gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingNoteId(null)}
                              className="px-2 py-0.5 text-[10px] text-slate-500 cursor-pointer"
                            >
                              Cancel
                            </button>
                            <button
                              type="button"
                              onClick={() => handleSaveNote(lead.id)}
                              className="px-2 py-0.5 rounded bg-amber-600 text-white text-[10px] cursor-pointer"
                            >
                              Save
                            </button>
                          </div>
                        </div>
                      ) : (
                        lead.notes && (
                          <div className="text-[11px] text-slate-500 bg-slate-50 rounded p-2 whitespace-pre-wrap">
                            {lead.notes}
                          </div>
                        )
                      )}

                      <div className="pt-1 border-t border-slate-100 flex items-center justify-between">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingNoteId(lead.id);
                              setNoteDraft(lead.notes || '');
                            }}
                            className="p-1 rounded hover:bg-amber-50 text-slate-500 cursor-pointer"
                            title="Edit notes"
                          >
                            <StickyNote className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onOpenOutreach(null, lead.person_id)}
                            className="p-1 rounded hover:bg-amber-50 text-amber-700 cursor-pointer"
                            title="Draft Pitch"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                          </button>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            disabled={sIdx === 0}
                            onClick={() => handleMoveStage(lead, -1)}
                            className="p-1 rounded border border-slate-200 disabled:opacity-30 hover:bg-amber-50 cursor-pointer"
                          >
                            <ArrowLeft className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            disabled={sIdx === PIPELINE_STAGES.length - 1}
                            onClick={() => handleMoveStage(lead, 1)}
                            className="p-1 rounded border border-slate-200 disabled:opacity-30 hover:bg-amber-50 cursor-pointer"
                          >
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
