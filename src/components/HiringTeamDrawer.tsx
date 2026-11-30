import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  ExternalLink,
  Loader2,
  Mail,
  Sparkles,
  UserPlus,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { HiringTeamMember, MasterJob, Person } from '@shared/types';
import {
  fetchCompanyPeople,
  scanCompanyRoster,
  unlockPersonToPipeline,
  verifyPersonEmail
} from '@/services/dataService';
import { rankHiringTeam } from '@/services/aiService';
import { copyToClipboard } from '@/lib/clipboard';
import { CompanyLogo } from './CompanyLogo';

interface HiringTeamDrawerProps {
  job: MasterJob | null;
  selectedClientId: string | null;
  onClose: () => void;
  onOpenDossier: (person: Person, job?: MasterJob) => void;
  onOpenOutreach: (jobId: string, personId: string) => void;
  onPipelineUpdated: () => void;
}

export const HiringTeamDrawer: React.FC<HiringTeamDrawerProps> = ({
  job,
  selectedClientId,
  onClose,
  onOpenDossier,
  onOpenOutreach,
  onPipelineUpdated
}) => {
  const [members, setMembers] = useState<HiringTeamMember[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyPersonId, setBusyPersonId] = useState<string | null>(null);
  const [statusNote, setStatusNote] = useState('');

  useEffect(() => {
    if (!job) return;
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setStatusNote('Checking existing company contacts…');
      try {
        let roster = await fetchCompanyPeople(job.company_id);
        if (roster.length === 0) {
          setStatusNote('Scanning company roster via LeadOcean…');
          await scanCompanyRoster(job.company_id, selectedClientId);
          roster = await fetchCompanyPeople(job.company_id);
        }

        if (cancelled) return;
        if (roster.length === 0) {
          setMembers([]);
          setStatusNote('No decision-makers found for this company.');
          return;
        }

        setStatusNote('Ranking Hiring Manager & Backup Decision-Makers…');
        const ranked = await rankHiringTeam(job, roster);
        if (!cancelled) {
          setMembers(ranked.members);
          setStatusNote('');
        }
      } catch (err: any) {
        if (!cancelled) {
          toast.error(err?.message || 'Failed to load hiring team');
          setStatusNote('');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    return () => {
      cancelled = true;
    };
  }, [job?.id]);

  if (!job) return null;

  const handleFindEmail = async (member: HiringTeamMember) => {
    setBusyPersonId(member.person.id);
    try {
      const res = await verifyPersonEmail(member.person.id, selectedClientId, {
        allowSafeCatchAll: true,
        unlockToPipeline: Boolean(selectedClientId)
      });
      if (res.verifiedEmail) {
        setMembers((prev) =>
          prev.map((m) =>
            m.person.id === member.person.id
              ? {
                  ...m,
                  person: {
                    ...m.person,
                    work_email: res.verifiedEmail,
                    email_status: res.emailStatus
                  }
                }
              : m
          )
        );
        toast.success(`Verified: ${res.verifiedEmail}`);
        onPipelineUpdated();
      } else {
        toast.info(`Email status: ${res.emailStatus}`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Verification failed');
    } finally {
      setBusyPersonId(null);
    }
  };

  const handleUnlock = async (member: HiringTeamMember) => {
    if (!selectedClientId) {
      toast.error('Select a client workspace in the sidebar to add leads to Pipeline.');
      return;
    }
    setBusyPersonId(member.person.id);
    try {
      await unlockPersonToPipeline(member.person.id, selectedClientId, 'new_lead', 'hiring_team');
      toast.success(`${member.person.full_name} added to Pipeline`);
      onPipelineUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to add to pipeline');
    } finally {
      setBusyPersonId(null);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-amber-200 flex flex-col">
        <div className="p-5 border-b border-amber-100 flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <CompanyLogo
              logoUrl={job.company_logo}
              domain={job.company_domain}
              name={job.company_name}
              size="md"
            />
            <div className="min-w-0">
              <div className="text-[11px] font-bold uppercase tracking-wider text-amber-700 flex items-center gap-1">
                <Users className="w-3.5 h-3.5" />
                Hiring Team Intelligence
              </div>
              <h2 className="text-base font-bold text-slate-900 truncate">{job.title}</h2>
              <div className="text-xs text-slate-500 truncate">{job.company_name}</div>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-lg text-slate-400 hover:text-slate-700 cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loading ? (
            <div className="py-16 flex flex-col items-center gap-2 text-xs text-slate-500">
              <Loader2 className="w-6 h-6 animate-spin text-amber-600" />
              <span>{statusNote || 'Identifying hiring decision-makers…'}</span>
            </div>
          ) : members.length === 0 ? (
            <div className="py-16 text-center text-xs text-slate-500">
              {statusNote || 'No relevant decision-makers matched this role.'}
            </div>
          ) : (
            members.map((m, idx) => (
              <div
                key={m.person.id}
                className={`rounded-2xl border p-4 space-y-3 ${
                  idx === 0
                    ? 'bg-amber-50/50 border-amber-300'
                    : 'bg-white border-slate-200 hover:border-amber-200'
                }`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                          idx === 0
                            ? 'bg-amber-600 text-white'
                            : 'bg-slate-100 text-slate-700'
                        }`}
                      >
                        {idx === 0 ? 'Rank #1 · Primary Hiring Manager' : `Rank #${idx + 1} · Backup`}
                      </span>
                      {m.confidence && (
                        <span className="text-[10px] font-mono text-slate-500">{m.confidence} Match</span>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => onOpenDossier(m.person, job)}
                      className="mt-1.5 text-sm font-bold text-slate-900 hover:text-amber-700 text-left cursor-pointer block"
                    >
                      {m.person.full_name}
                    </button>
                    <div className="text-xs text-slate-600">{m.person.title}</div>
                    {m.person.location && (
                      <div className="text-[11px] text-slate-400 mt-0.5">{m.person.location}</div>
                    )}
                  </div>

                  {m.person.linkedin_url && (
                    <a
                      href={m.person.linkedin_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-500 hover:text-amber-700 shrink-0"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                    </a>
                  )}
                </div>

                {m.whyThisPerson && (
                  <div className="text-[11px] text-slate-600 bg-white/80 rounded-lg px-3 py-2 border border-amber-100">
                    {m.whyThisPerson}
                  </div>
                )}

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {m.person.work_email ? (
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyToClipboard(m.person.work_email!);
                        if (ok) toast.success('Email copied');
                      }}
                      className="px-3 py-1.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-mono flex items-center gap-1.5 cursor-pointer"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {m.person.work_email}
                      <Copy className="w-3 h-3" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={busyPersonId === m.person.id}
                      onClick={() => handleFindEmail(m)}
                      className="px-3 py-1.5 rounded-lg btn-amber-primary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                    >
                      {busyPersonId === m.person.id ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Mail className="w-3.5 h-3.5" />
                      )}
                      Find &amp; Verify Email
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={busyPersonId === m.person.id}
                    onClick={() => handleUnlock(m)}
                    className="px-3 py-1.5 rounded-lg btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Add to Pipeline
                  </button>

                  <button
                    type="button"
                    onClick={() => onOpenOutreach(job.id, m.person.id)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white text-slate-700 hover:border-amber-300 text-xs flex items-center gap-1.5 cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                    Pitch
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
};
