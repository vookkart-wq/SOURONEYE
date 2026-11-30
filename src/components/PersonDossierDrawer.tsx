import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  Briefcase,
  Building2,
  Check,
  Copy,
  ExternalLink,
  Globe,
  GraduationCap,
  Linkedin,
  Loader2,
  Mail,
  MapPin,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  User,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { MasterJob, Person } from '@shared/types';
import { isRealFullDossier, parsePersonDossier } from '@shared/dossierParser';
import {
  enrichSinglePerson,
  unlockPersonMobile,
  verifyPersonEmail
} from '@/services/dataService';
import { copyToClipboard } from '@/lib/clipboard';

interface PersonDossierDrawerProps {
  person: Person | null;
  contextJob?: MasterJob | null;
  selectedClientId: string | null;
  onClose: () => void;
  onPersonUpdated: (updated: Person) => void;
}

export const PersonDossierDrawer: React.FC<PersonDossierDrawerProps> = ({
  person,
  contextJob,
  selectedClientId,
  onClose,
  onPersonUpdated
}) => {
  const [curr, setCurr] = useState<Person | null>(person);
  const [activeSection, setActiveSection] = useState<'person' | 'company'>('person');
  const [enriching, setEnriching] = useState(false);
  const [verifyingReoon, setVerifyingReoon] = useState(false);
  const [unlockingMobile, setUnlockingMobile] = useState(false);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  // V1 auto-unlock behavior: open drawer immediately, enrich via LeadOcean (/v1/people/enrich reveal_email:true),
  // and if LeadOcean has no verified email, automatically trigger Reoon 15-pattern backup verification.
  useEffect(() => {
    setCurr(person);
    setActiveSection('person');
    setEnriching(false);
    setVerifyingReoon(false);

    if (!person) return;
    let cancelled = false;

    const autoEnrichAndVerify = async () => {
      if (isRealFullDossier(person)) return;

      setEnriching(true);
      let latest = person;

      try {
        const res = await enrichSinglePerson(person.id, selectedClientId);
        if (!cancelled && res.person) {
          latest = { ...latest, ...res.person };
          setCurr(latest);
          onPersonUpdated(latest);
          if (latest.work_email) {
            toast.success(`Verified email unlocked: ${latest.work_email}`, { id: `email-${latest.id}` });
          }
        }
      } catch {
        // Continue to Reoon backup check if LeadOcean returned no verified email
      } finally {
        if (!cancelled) setEnriching(false);
      }

      if (cancelled) return;

      // V1 Reoon backup: runs automatically whenever LeadOcean returned no verified email
      if (!latest.work_email && !latest.raw_data?.permutation_attempted) {
        setVerifyingReoon(true);
        try {
          const r = await verifyPersonEmail(latest.id, selectedClientId, {
            allowSafeCatchAll: false,
            unlockToPipeline: false
          });
          if (!cancelled) {
            const patched: Person = {
              ...latest,
              work_email: r.verifiedEmail || latest.work_email || undefined,
              email_status: r.verifiedEmail ? 'verified' : r.emailStatus,
              raw_data: { ...(latest.raw_data || {}), permutation_attempted: true }
            };
            latest = patched;
            setCurr(patched);
            onPersonUpdated(patched);
            if (r.verifiedEmail) {
              toast.success(`Verified email via Reoon: ${r.verifiedEmail}`, { id: `email-${latest.id}` });
            }
          }
        } catch {
          // Non-blocking
        } finally {
          if (!cancelled) setVerifyingReoon(false);
        }
      }
    };

    autoEnrichAndVerify();
    return () => {
      cancelled = true;
    };
  }, [person?.id]);

  useEffect(() => {
    if (!curr) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [Boolean(curr), onClose]);

  const dossier = useMemo(() => (curr ? parsePersonDossier(curr, contextJob) : null), [curr, contextJob]);

  if (!curr || !dossier) return null;

  const handleCopy = async (value: string, label: string) => {
    const ok = await copyToClipboard(value);
    if (ok) {
      setCopiedValue(value);
      toast.success(`${label} copied`);
      setTimeout(() => setCopiedValue(null), 2000);
    }
  };

  const handleDeepEnrich = async () => {
    setEnriching(true);
    try {
      const res = await enrichSinglePerson(curr.id, selectedClientId);
      if (res.person) {
        const merged = { ...curr, ...res.person };
        setCurr(merged);
        onPersonUpdated(merged);
        if (merged.work_email) {
          toast.success(`Verified email unlocked: ${merged.work_email}`);
        } else {
          setVerifyingReoon(true);
          const v = await verifyPersonEmail(merged.id, selectedClientId, {
            allowSafeCatchAll: false,
            forceRetry: true
          });
          setVerifyingReoon(false);
          const updated: Person = {
            ...merged,
            work_email: v.verifiedEmail || merged.work_email || undefined,
            email_status: v.verifiedEmail ? 'verified' : v.emailStatus,
            raw_data: { ...(merged.raw_data || {}), permutation_attempted: true }
          };
          setCurr(updated);
          onPersonUpdated(updated);
          if (v.verifiedEmail) toast.success(`Verified via Reoon: ${v.verifiedEmail}`);
          else toast.info(`Dossier updated (email status: ${v.emailStatus})`);
        }
      }
    } catch (err: any) {
      toast.error(err?.message || 'LeadOcean enrichment failed');
    } finally {
      setEnriching(false);
      setVerifyingReoon(false);
    }
  };

  const handleVerifyEmailReoon = async () => {
    setVerifyingReoon(true);
    try {
      const res = await verifyPersonEmail(curr.id, selectedClientId, {
        allowSafeCatchAll: false,
        unlockToPipeline: false,
        forceRetry: true
      });
      const merged: Person = {
        ...curr,
        work_email: res.verifiedEmail || curr.work_email || undefined,
        email_status: res.verifiedEmail ? 'verified' : res.emailStatus,
        raw_data: { ...(curr.raw_data || {}), permutation_attempted: true }
      };
      setCurr(merged);
      onPersonUpdated(merged);
      if (res.verifiedEmail) {
        toast.success(`Verified email: ${res.verifiedEmail}`);
      } else {
        toast.info(`Reoon check complete: ${res.emailStatus}`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Email verification failed');
    } finally {
      setVerifyingReoon(false);
    }
  };

  const handleUnlockPhone = async () => {
    setUnlockingMobile(true);
    try {
      const res = await unlockPersonMobile(curr.id, selectedClientId);
      if (res.success && res.phone) {
        const merged = { ...curr, phone: res.phone, has_mobile: true };
        setCurr(merged);
        onPersonUpdated(merged);
        toast.success(`Direct phone unlocked: ${res.phone}`);
      } else {
        toast.info(res.error || 'No direct phone number found in LeadOcean');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to unlock phone');
    } finally {
      setUnlockingMobile(false);
    }
  };

  const primaryEmail = dossier.emails[0]?.email;

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[60] flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
    >
      <div
        data-testid="person-dossier-drawer"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-4xl bg-white h-full shadow-2xl border-l border-amber-200/80 flex flex-col font-sans"
      >
        {/* Top Sticky Header (V1 Style) */}
        <div className="px-6 py-4 border-b border-amber-200/80 bg-white flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center space-x-3.5 min-w-0">
            {dossier.avatarUrl ? (
              <img
                src={dossier.avatarUrl}
                alt={curr.full_name}
                className="w-12 h-12 rounded-2xl object-cover border border-amber-200/80 shrink-0"
              />
            ) : (
              <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-100 to-amber-200/90 border border-amber-300/80 flex items-center justify-center text-amber-900 font-bold text-base font-mono shrink-0">
                {(curr.first_name?.[0] || curr.full_name?.[0] || 'C')}
                {(curr.last_name?.[0] || '')}
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-bold text-[#1E293B] truncate">{curr.full_name}</h2>
                {curr.work_email && curr.email_status === 'verified' && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3" /> Verified
                  </span>
                )}
                {dossier.isDecisionMaker && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-900 border border-amber-200">
                    Decision Maker
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B] mt-0.5 truncate">
                <span className="font-semibold text-amber-900 truncate">{curr.title}</span>
                {dossier.company.name && (
                  <>
                    <span>•</span>
                    <span className="font-medium text-slate-700 truncate">{dossier.company.name}</span>
                  </>
                )}
                {curr.location && (
                  <>
                    <span>•</span>
                    <span className="flex items-center gap-1">
                      <MapPin className="w-3 h-3 text-slate-400" />
                      <span>{curr.location}</span>
                    </span>
                  </>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={enriching}
              onClick={handleDeepEnrich}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100 cursor-pointer disabled:opacity-50"
              title="Refresh full LeadOcean dossier"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${enriching ? 'animate-spin' : ''}`} />
              <span>{enriching ? 'Unlocking...' : 'Refresh Dossier'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 cursor-pointer"
              title="Close drawer (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* 2-Section V1 Navigation Bar (Person Details + Company Intel — zero AI Hooks / zero LinkedIn Feed) */}
        <div className="px-6 py-2.5 bg-white border-b border-amber-200/80 shrink-0">
          <div className="flex items-center space-x-2 max-w-md">
            <button
              type="button"
              onClick={() => setActiveSection('person')}
              className={`flex-1 flex items-center justify-center space-x-2 py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer border ${
                activeSection === 'person'
                  ? 'bg-amber-50 text-amber-900 border-amber-300 shadow-2xs font-bold'
                  : 'bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 border-transparent'
              }`}
            >
              <User className="w-4 h-4 text-amber-700" />
              <span>1. Person Details</span>
            </button>

            <button
              type="button"
              onClick={() => setActiveSection('company')}
              className={`flex-1 flex items-center justify-center space-x-2 py-2 px-3 rounded-xl text-xs font-semibold transition-all cursor-pointer border ${
                activeSection === 'company'
                  ? 'bg-amber-50 text-amber-900 border-amber-300 shadow-2xs font-bold'
                  : 'bg-white text-slate-600 hover:text-slate-900 hover:bg-slate-50 border-transparent'
              }`}
            >
              <Building2 className="w-4 h-4 text-amber-700" />
              <span>2. Company Intel</span>
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-6 space-y-6 bg-white text-[#1E293B] text-xs">
          {(enriching || verifyingReoon) && (
            <div className="p-3.5 rounded-2xl bg-gradient-to-r from-amber-500/10 via-orange-500/10 to-amber-500/10 border border-amber-300/80 flex items-center gap-3">
              <Loader2 className="w-4 h-4 text-amber-700 animate-spin shrink-0" />
              <div>
                <div className="font-bold text-amber-950">
                  {enriching ? 'Retrieving full profile dossier…' : 'Running 15-pattern Reoon email backup…'}
                </div>
                <div className="text-[11px] text-amber-800">
                  {enriching
                    ? 'Unlocking full career history, skills, verified email, and direct phone via LeadOcean.'
                    : 'Testing corporate email permutations via Reoon verification.'}
                </div>
              </div>
            </div>
          )}

          {activeSection === 'person' ? (
            <div className="space-y-6">
              {/* Verified Contact Intelligence Card */}
              <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-4">
                <div className="flex items-center justify-between border-b border-amber-100/80 pb-3">
                  <div className="flex items-center space-x-2">
                    <ShieldCheck className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Verified Contact Intelligence
                    </h3>
                  </div>
                  <span className="text-[11px] font-mono text-slate-500">
                    {primaryEmail ? 'Verified Direct Contact' : 'Profile Intelligence Record'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {/* Work Emails */}
                  <div className="p-3.5 rounded-xl bg-slate-50/70 border border-amber-200/60 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] uppercase font-bold text-[#64748B] flex items-center gap-1">
                        <Mail className="w-3.5 h-3.5 text-amber-700" /> Work Email
                      </span>
                      {!primaryEmail && !enriching && !verifyingReoon && (
                        <button
                          type="button"
                          onClick={handleVerifyEmailReoon}
                          className="text-[10px] font-bold text-amber-800 hover:underline cursor-pointer"
                        >
                          Run Reoon
                        </button>
                      )}
                    </div>
                    {dossier.emails.length > 0 ? (
                      <div className="space-y-1.5">
                        {dossier.emails.map((em) => (
                          <div key={em.email} className="flex items-center justify-between gap-1.5">
                            <div className="min-w-0">
                              <div className="font-mono font-semibold text-[#1E293B] truncate">{em.email}</div>
                              <div className="text-[10px] text-slate-400">
                                {em.type || 'work'} {em.status ? `• ${em.status}` : ''}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopy(em.email, 'Email')}
                              className="p-1 rounded-md text-amber-800 hover:bg-amber-100/80 cursor-pointer shrink-0"
                              title="Copy email"
                            >
                              {copiedValue === em.email ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="text-slate-500">
                        {enriching ? 'Checking LeadOcean…' : verifyingReoon ? 'Checking Reoon…' : `Not found (${curr.email_status || 'unverified'})`}
                      </div>
                    )}
                  </div>

                  {/* Direct Phones */}
                  <div className="p-3.5 rounded-xl bg-slate-50/70 border border-amber-200/60 space-y-2">
                    <span className="text-[10px] uppercase font-bold text-[#64748B] flex items-center gap-1">
                      <Phone className="w-3.5 h-3.5 text-amber-700" /> Direct Phone
                    </span>
                    {dossier.phones.length > 0 ? (
                      <div className="space-y-1.5">
                        {dossier.phones.map((ph) => (
                          <div key={ph.phone} className="flex items-center justify-between gap-1.5">
                            <div className="min-w-0">
                              <div className="font-mono font-semibold text-[#1E293B] truncate">{ph.phone}</div>
                              {ph.type && <div className="text-[10px] text-slate-400 capitalize">{ph.type}</div>}
                            </div>
                            <button
                              type="button"
                              onClick={() => handleCopy(ph.phone, 'Phone')}
                              className="p-1 rounded-md text-amber-800 hover:bg-amber-100/80 cursor-pointer shrink-0"
                              title="Copy phone"
                            >
                              {copiedValue === ph.phone ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : curr.has_mobile ? (
                      <button
                        type="button"
                        disabled={unlockingMobile}
                        onClick={handleUnlockPhone}
                        className="px-3 py-1.5 rounded-lg text-xs font-bold text-white bg-gradient-to-r from-amber-600 to-orange-600 hover:from-amber-700 hover:to-orange-700 inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                      >
                        <Phone className="w-3 h-3" />
                        <span>{unlockingMobile ? 'Unlocking...' : 'Unlock Mobile'}</span>
                      </button>
                    ) : (
                      <div className="text-slate-500">Direct phone not on file</div>
                    )}
                  </div>

                  {/* LinkedIn Profile */}
                  <div className="p-3.5 rounded-xl bg-slate-50/70 border border-amber-200/60 space-y-2">
                    <span className="text-[10px] uppercase font-bold text-[#64748B] flex items-center gap-1">
                      <Linkedin className="w-3.5 h-3.5 text-[#0077b5]" /> LinkedIn Profile
                    </span>
                    {curr.linkedin_url ? (
                      <div className="flex items-center justify-between gap-1.5">
                        <a
                          href={curr.linkedin_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="font-mono font-semibold text-[#0A66C2] hover:underline truncate"
                        >
                          {curr.linkedin_url.replace(/^https?:\/\/(www\.)?/, '')}
                        </a>
                        <button
                          type="button"
                          onClick={() => handleCopy(curr.linkedin_url!, 'LinkedIn URL')}
                          className="p-1 rounded-md text-amber-800 hover:bg-amber-100/80 cursor-pointer shrink-0"
                          title="Copy LinkedIn URL"
                        >
                          {copiedValue === curr.linkedin_url ? (
                            <Check className="w-3.5 h-3.5 text-emerald-600" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    ) : (
                      <div className="text-slate-500">Not listed</div>
                    )}
                  </div>
                </div>

                {/* Metadata Grid */}
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
                  <div className="p-2.5 rounded-xl bg-white border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Department</span>
                    <span className="font-semibold text-[#1E293B] mt-0.5 block truncate">
                      {curr.department || 'General'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Seniority Level</span>
                    <span className="font-semibold text-[#1E293B] mt-0.5 block capitalize">
                      {curr.seniority?.replace('_', ' ') || 'Executive'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Connections</span>
                    <span className="font-semibold text-[#1E293B] mt-0.5 block">
                      {dossier.connectionsCount ? `${dossier.connectionsCount.toLocaleString()}+` : '—'}
                    </span>
                  </div>
                  <div className="p-2.5 rounded-xl bg-white border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Location</span>
                    <span className="font-semibold text-[#1E293B] mt-0.5 block truncate">
                      {curr.location || '—'}
                    </span>
                  </div>
                </div>
              </div>

              {/* Executive Summary */}
              {dossier.summary && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950 flex items-center gap-1.5">
                    <User className="w-4 h-4 text-amber-700" />
                    Executive Biography &amp; Summary
                  </h3>
                  <p className="text-[#334155] leading-relaxed whitespace-pre-line">{dossier.summary}</p>
                </div>
              )}

              {/* Career Experience Timeline */}
              <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-4">
                <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                  <Briefcase className="w-4 h-4 text-amber-700" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                    Career Experience Timeline ({dossier.experiences.length})
                  </h3>
                </div>

                {dossier.experiences.length > 0 ? (
                  <div className="space-y-3">
                    {dossier.experiences.map((exp, i) => (
                      <div key={i} className="p-4 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-2">
                        <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center space-x-3 min-w-0">
                            <div className="w-9 h-9 rounded-xl bg-white border border-amber-200/80 flex items-center justify-center text-amber-900 font-bold text-xs shrink-0 font-mono">
                              {exp.company?.[0] || 'C'}
                            </div>
                            <div className="min-w-0">
                              <span className="font-bold text-xs text-[#1E293B] block leading-snug">{exp.title}</span>
                              <span className="text-[11px] font-semibold text-amber-900 block">{exp.company}</span>
                            </div>
                          </div>
                          <div className="text-right shrink-0 text-[10px] text-[#64748B] font-mono">
                            {(exp.startDate || exp.endDate) && (
                              <span>
                                {exp.startDate || '—'} – {exp.endDate || 'Present'}
                              </span>
                            )}
                            {exp.seniority && (
                              <span className="block text-[10px] text-slate-500 capitalize">
                                {exp.seniority.replace('_', ' ')}
                              </span>
                            )}
                            {exp.location && <span className="block text-[10px] text-slate-400">{exp.location}</span>}
                          </div>
                        </div>
                        {exp.description && (
                          <p className="text-[11px] text-[#475569] leading-relaxed pt-2 border-t border-amber-100/60 whitespace-pre-line">
                            {exp.description}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="p-4 rounded-xl bg-slate-50 border border-amber-200/60 text-slate-500">
                    No career timeline retrieved for this profile yet.
                  </div>
                )}
              </div>

              {/* Academic Background & Education */}
              {dossier.educations.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <GraduationCap className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Academic Background ({dossier.educations.length})
                    </h3>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {dossier.educations.map((edu, idx) => (
                      <div key={idx} className="p-3.5 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                        <span className="font-bold text-[#1E293B] block">{edu.schoolName}</span>
                        {(edu.degreeName || edu.fieldOfStudy) && (
                          <div className="text-slate-600 font-medium text-[11px]">
                            {[edu.degreeName, edu.fieldOfStudy].filter(Boolean).join(' • ')}
                          </div>
                        )}
                        {(edu.startDate || edu.endDate) && (
                          <span className="text-[10px] text-slate-400 font-mono block">
                            {edu.startDate || ''} {edu.startDate && edu.endDate ? '–' : ''} {edu.endDate || ''}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Verified Skills & Competencies */}
              {dossier.skills.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Sparkles className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Verified Skills &amp; Competencies ({dossier.skills.length})
                    </h3>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-56 overflow-y-auto">
                    {dossier.skills.map((skill, idx) => (
                      <span
                        key={idx}
                        className="px-2.5 py-1 rounded-lg text-xs font-medium bg-slate-50 text-[#334155] border border-amber-200/60"
                      >
                        {skill}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Certifications & Licenses */}
              {dossier.certifications.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Award className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Certifications &amp; Licenses ({dossier.certifications.length})
                    </h3>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    {dossier.certifications.map((cert, idx) => (
                      <div key={idx} className="p-3.5 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                        <span className="font-bold text-[#1E293B] block">{cert.name}</span>
                        {cert.authority && <span className="text-amber-900 font-semibold text-[11px] block">{cert.authority}</span>}
                        {cert.date && <span className="text-[10px] text-slate-400 font-mono block">{cert.date}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Languages */}
              {dossier.languages.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Globe className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Languages ({dossier.languages.length})
                    </h3>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {dossier.languages.map((lang, idx) => (
                      <span
                        key={idx}
                        className="px-3 py-1 rounded-xl bg-slate-50 border border-amber-200/60 font-semibold text-[#1E293B] capitalize"
                      >
                        {lang}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Awards */}
              {dossier.awards.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Award className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Honors &amp; Awards ({dossier.awards.length})
                    </h3>
                  </div>
                  <div className="space-y-2">
                    {dossier.awards.map((aw, idx) => (
                      <div key={idx} className="p-3 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                        <span className="font-bold text-[#1E293B] block">{aw.title}</span>
                        {aw.issuer && <span className="text-amber-900 font-medium text-[11px] block">{aw.issuer}</span>}
                        {aw.description && <p className="text-[11px] text-slate-600">{aw.description}</p>}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* SECTION 2: COMPANY INTEL */
            <div className="space-y-6">
              <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-4">
                <div className="flex items-center justify-between border-b border-amber-100/80 pb-4">
                  <div className="flex items-center space-x-3">
                    <div className="w-11 h-11 rounded-2xl bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-800">
                      <Building2 className="w-5 h-5" />
                    </div>
                    <div>
                      <h3 className="text-base font-bold text-[#1E293B]">{dossier.company.name || 'Company'}</h3>
                      {dossier.company.domain && (
                        <a
                          href={`https://${dossier.company.domain}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-amber-800 hover:underline font-mono inline-flex items-center gap-1"
                        >
                          <span>{dossier.company.domain}</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                  {dossier.company.linkedinUrl && (
                    <a
                      href={dossier.company.linkedinUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-xl bg-[#F0F7FE] text-[#0A66C2] border border-[#D0E8FD] font-semibold inline-flex items-center gap-1.5"
                    >
                      <Linkedin className="w-3.5 h-3.5" />
                      <span>LinkedIn</span>
                    </a>
                  )}
                </div>

                {dossier.company.description && (
                  <p className="text-[#334155] leading-relaxed">{dossier.company.description}</p>
                )}

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                  <div className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Total Staff</span>
                    <span className="font-bold text-[#1E293B] mt-0.5 block">
                      {dossier.company.headcount
                        ? `${dossier.company.headcount.toLocaleString()} employees`
                        : dossier.company.employeeRange || 'Not specified'}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Industry</span>
                    <span className="font-bold text-[#1E293B] mt-0.5 block truncate">
                      {dossier.company.industry || 'Technology'}
                    </span>
                  </div>
                  <div className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Headquarters</span>
                    <span className="font-bold text-[#1E293B] mt-0.5 block truncate">
                      {dossier.company.headquarters || '—'}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
