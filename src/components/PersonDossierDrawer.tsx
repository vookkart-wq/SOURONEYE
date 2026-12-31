import React, { useEffect, useMemo, useState } from 'react';
import {
  Award,
  BookOpen,
  Briefcase,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  Code2,
  Copy,
  DollarSign,
  ExternalLink,
  FileCode2,
  Globe,
  GraduationCap,
  HeartHandshake,
  Layers,
  Linkedin,
  Loader2,
  Mail,
  MapPin,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  User,
  Users,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { MasterJob, Person } from '@shared/types';
import { isRealFullDossier, parsePersonDossier } from '@shared/dossierParser';
import { isCurrentCompanyEmail, type EmailMatchCategory } from '@shared/emailDomain';
import {
  enrichSinglePerson,
  fetchPersonFullDetails,
  unlockPersonMobile,
  verifyPersonEmail
} from '@/services/dataService';
import { supabase } from '@/lib/supabase';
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
  const [dbCompany, setDbCompany] = useState<any>(null);
  const [activeSection, setActiveSection] = useState<'person' | 'company'>('person');
  const [enriching, setEnriching] = useState(false);
  const [verifyingReoon, setVerifyingReoon] = useState(false);
  const [unlockingMobile, setUnlockingMobile] = useState(false);
  const [copiedValue, setCopiedValue] = useState<string | null>(null);

  useEffect(() => {
    setCurr(person);
    setDbCompany(null);
    setActiveSection('person');
    setEnriching(false);
    setVerifyingReoon(false);

    if (!person) return;
    let cancelled = false;

    const loadAndEnrich = async () => {
      let latest = person;

      // Lazy-load raw_data & full company details if omitted (e.g. from PeopleDirectoryTable excludeRawData)
      if (!latest.raw_data && latest.id) {
        const full = await fetchPersonFullDetails(latest.id);
        if (cancelled) return;
        if (full) {
          latest = {
            ...full,
            // Preserve client-mode masked email if caller had masked it
            work_email: person.work_email === undefined && person.email_status === 'unverified' ? undefined : full.work_email,
            email_status: person.work_email === undefined && person.email_status === 'unverified' ? 'unverified' : full.email_status
          };
          setCurr(latest);
        }
      }

      let resolvedCompany: any = null;
      if (latest.company_id) {
        const { data } = await supabase
          .from('master_companies')
          .select('*')
          .eq('id', latest.company_id)
          .maybeSingle();
        if (cancelled) return;
        if (data) {
          resolvedCompany = data;
          setDbCompany(data);
        }
      }

      const emailCtx = (p: Person) => ({
        companyDomain: p.company_domain || resolvedCompany?.domain || contextJob?.company_domain || '',
        companyName: p.company_name || resolvedCompany?.name || contextJob?.company_name || '',
        rawData: p.raw_data
      });

      if (!isRealFullDossier(latest)) {
        setEnriching(true);
        try {
          const res = await enrichSinglePerson(latest.id, selectedClientId, false);
          if (!cancelled && res.person) {
            latest = { ...latest, ...res.person };
            setCurr(latest);
            onPersonUpdated(latest);
            if (latest.work_email && isCurrentCompanyEmail(latest.work_email, emailCtx(latest))) {
              toast.success(`Verified email unlocked: ${latest.work_email}`, { id: `email-${latest.id}` });
            }
          }
        } catch {
          // Continue to Reoon backup check if LeadOcean returned no verified current-domain email
        } finally {
          if (!cancelled) setEnriching(false);
        }
      }

      if (cancelled) return;

      const hasCurrentEmail = isCurrentCompanyEmail(latest.work_email, emailCtx(latest));
      if (!hasCurrentEmail && !latest.raw_data?.permutation_attempted) {
        setVerifyingReoon(true);
        try {
          const r = await verifyPersonEmail(latest.id, selectedClientId, {
            allowSafeCatchAll: false,
            unlockToPipeline: false
          });
          if (!cancelled) {
            const patched: Person = {
              ...latest,
              work_email: r.verifiedEmail || (hasCurrentEmail ? latest.work_email : undefined),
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

    loadAndEnrich();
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

  const effectivePerson = useMemo(() => {
    if (!curr) return null;
    if (!dbCompany) return curr;
    return {
      ...curr,
      company_name: curr.company_name || dbCompany.name,
      company_domain: curr.company_domain || dbCompany.domain,
      company_logo: curr.company_logo || dbCompany.logo_url,
      company_description: curr.company_description || dbCompany.description,
      company_headquarters: curr.company_headquarters || dbCompany.headquarters,
      company_employee_range: curr.company_employee_range || dbCompany.employee_range,
      company_industry: curr.company_industry || dbCompany.industry,
      company_linkedin_headcount: curr.company_linkedin_headcount || dbCompany.linkedin_headcount,
      company_linkedin_url: curr.company_linkedin_url || dbCompany.linkedin_url
    } as Person;
  }, [curr, dbCompany]);

  const dossier = useMemo(
    () => (effectivePerson ? parsePersonDossier(effectivePerson, contextJob) : null),
    [effectivePerson, contextJob]
  );

  // Match rationale when opened from a job context
  const matchRationale = useMemo(() => {
    if (!curr || !contextJob) return null;
    const tc = contextJob.ai_target_contacts || contextJob.jev_raw?.ai_target_contacts;
    if (!tc) return null;
    const all = [tc.primary, ...(tc.backups || [])].filter(Boolean) as Array<NonNullable<typeof tc.primary>>;
    const hit = all.find(
      (c) => c.person_id === curr.id || (curr.ai_ark_id && c.person_id === curr.ai_ark_id)
    );
    return hit?.reason || null;
  }, [curr, contextJob]);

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
      const res = await enrichSinglePerson(curr.id, selectedClientId, true);
      if (res.person) {
        const merged = { ...curr, ...res.person };
        setCurr(merged);
        onPersonUpdated(merged);
        const hasCurrent = isCurrentCompanyEmail(merged.work_email, {
          companyDomain: merged.company_domain || dbCompany?.domain || contextJob?.company_domain || '',
          companyName: merged.company_name || dbCompany?.name || contextJob?.company_name || '',
          rawData: merged.raw_data
        });
        if (hasCurrent && merged.work_email) {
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
            work_email: v.verifiedEmail || (hasCurrent ? merged.work_email : undefined),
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
      const currentMatches = isCurrentCompanyEmail(curr.work_email, {
        companyDomain: curr.company_domain || dbCompany?.domain || contextJob?.company_domain || '',
        companyName: curr.company_name || dbCompany?.name || contextJob?.company_name || '',
        rawData: curr.raw_data
      });
      const merged: Person = {
        ...curr,
        work_email: res.verifiedEmail || (currentMatches ? curr.work_email : undefined),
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

  const currentEmails = dossier.emails.filter((e) => (e.category || 'current') === 'current');
  const hasCurrentEmail = currentEmails.length > 0;
  const emailBadgeMeta: Record<
    Exclude<EmailMatchCategory, 'current'>,
    { label: string; className: string; title: string }
  > = {
    old: {
      label: 'Old',
      className: 'bg-amber-50 text-amber-800 border-amber-200',
      title: 'Email domain does not match the current company'
    },
    school: {
      label: 'School',
      className: 'bg-indigo-50 text-indigo-700 border-indigo-200',
      title: 'Academic or university email domain'
    },
    personal: {
      label: 'Personal',
      className: 'bg-rose-50 text-rose-700 border-rose-200',
      title: 'Personal email provider'
    }
  };
  const g = dossier.company.headcountGrowth;
  const hasGrowth =
    g &&
    (g.oneMonth !== undefined ||
      g.threeMonths !== undefined ||
      g.sixMonths !== undefined ||
      g.oneYear !== undefined ||
      g.twoYears !== undefined);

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
        {/* Top Sticky Header */}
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
                {curr.first_name?.[0] || curr.full_name?.[0] || 'C'}
                {curr.last_name?.[0] || ''}
              </div>
            )}
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="text-base font-bold text-[#1E293B] truncate">{curr.full_name}</h2>
                {(dossier.isVerifiedBadge || (curr.work_email && curr.email_status === 'verified')) && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3" /> Verified
                  </span>
                )}
                {dossier.isDecisionMaker && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-900 border border-amber-200">
                    Decision Maker
                  </span>
                )}
                {dossier.isHiring && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-purple-50 text-purple-700 border border-purple-200">
                    Hiring
                  </span>
                )}
                {dossier.isOpenToWork && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                    Open to Work
                  </span>
                )}
                {dossier.isPremium && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-900 border border-amber-200">
                    Premium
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
              {dossier.headline && (
                <p
                  title={dossier.headline}
                  className="text-[11px] text-slate-500 italic truncate mt-0.5"
                >
                  {dossier.headline}
                </p>
              )}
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

        {/* 2-Section Navigation Bar (Person Details + Company Intel ONLY) */}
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
              {/* AI Sourcing & Match Rationale (when opened from a job context) */}
              {matchRationale && (
                <div className="p-4 rounded-2xl bg-amber-50/40 border border-amber-200/80 shadow-2xs space-y-1.5">
                  <div className="text-[10px] uppercase font-bold tracking-wider text-amber-900 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-amber-700" />
                    <span>Sourcing &amp; Match Rationale</span>
                    {contextJob?.title && (
                      <span className="text-slate-500 font-normal normal-case">· {contextJob.title}</span>
                    )}
                  </div>
                  <p className="text-xs text-[#334155] leading-relaxed">{matchRationale}</p>
                </div>
              )}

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
                    {hasCurrentEmail
                      ? 'Verified Direct Contact'
                      : dossier.emails.length > 0
                      ? 'No Current-Domain Email'
                      : 'Profile Intelligence Record'}
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {/* Work Emails */}
                  <div className="p-3.5 rounded-xl bg-slate-50/70 border border-amber-200/60 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10px] uppercase font-bold text-[#64748B] flex items-center gap-1">
                        <Mail className="w-3.5 h-3.5 text-amber-700" /> Work Email
                      </span>
                      {!hasCurrentEmail && !enriching && !verifyingReoon && (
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
                        {dossier.emails.map((em) => {
                          const cat = em.category && em.category !== 'current' ? em.category : null;
                          const badge = cat ? emailBadgeMeta[cat] : null;
                          return (
                            <div key={em.email} className="flex items-center justify-between gap-1.5">
                              <div className="min-w-0">
                                <div className="flex items-center gap-1.5 min-w-0">
                                  <span
                                    className={`font-mono font-semibold truncate ${
                                      badge ? 'text-slate-500' : 'text-[#1E293B]'
                                    }`}
                                  >
                                    {em.email}
                                  </span>
                                  {badge && (
                                    <span
                                      title={badge.title}
                                      className={`px-1.5 py-0.5 rounded-full text-[9px] font-bold uppercase tracking-wide border shrink-0 ${badge.className}`}
                                    >
                                      {badge.label}
                                    </span>
                                  )}
                                </div>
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
                          );
                        })}
                      </div>
                    ) : (
                      <div className="text-slate-500">
                        {enriching
                          ? 'Checking LeadOcean…'
                          : verifyingReoon
                          ? 'Checking Reoon…'
                          : `Not found (${curr.email_status || 'unverified'})`}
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
                      {dossier.department || 'General'}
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
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Followers</span>
                    <span className="font-semibold text-[#1E293B] mt-0.5 block">
                      {dossier.followersCount ? dossier.followersCount.toLocaleString() : '—'}
                    </span>
                  </div>
                </div>

                {/* Career & Role Tenure Metrics */}
                {(dossier.careerStartDate || dossier.roleTenureStartDate || dossier.companyTenureStartDate) && (
                  <div className="pt-2 border-t border-amber-100/80 grid grid-cols-1 sm:grid-cols-3 gap-3">
                    {dossier.careerStartDate && (
                      <div className="p-2.5 rounded-xl bg-slate-50 border border-amber-200/60">
                        <span className="text-[10px] text-slate-500 uppercase font-bold flex items-center gap-1">
                          <Clock className="w-3 h-3 text-amber-700" /> Career Start
                        </span>
                        <span className="text-xs font-bold text-slate-800 mt-0.5 block font-mono">
                          {dossier.careerStartDate}
                        </span>
                      </div>
                    )}
                    {dossier.roleTenureStartDate && (
                      <div className="p-2.5 rounded-xl bg-slate-50 border border-amber-200/60">
                        <span className="text-[10px] text-slate-500 uppercase font-bold flex items-center gap-1">
                          <Clock className="w-3 h-3 text-amber-700" /> In Current Title
                        </span>
                        <span className="text-xs font-bold text-slate-800 mt-0.5 block font-mono">
                          Since {dossier.roleTenureStartDate}
                        </span>
                      </div>
                    )}
                    {dossier.companyTenureStartDate && (
                      <div className="p-2.5 rounded-xl bg-slate-50 border border-amber-200/60">
                        <span className="text-[10px] text-slate-500 uppercase font-bold flex items-center gap-1">
                          <Clock className="w-3 h-3 text-amber-700" /> At Current Employer
                        </span>
                        <span className="text-xs font-bold text-slate-800 mt-0.5 block font-mono">
                          Since {dossier.companyTenureStartDate}
                        </span>
                      </div>
                    )}
                  </div>
                )}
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
                            {exp.companyLogo ? (
                              <img
                                src={exp.companyLogo}
                                alt={exp.company}
                                className="w-9 h-9 rounded-xl object-contain bg-white p-1 border border-amber-200/80 shrink-0"
                              />
                            ) : (
                              <div className="w-9 h-9 rounded-xl bg-white border border-amber-200/80 flex items-center justify-center text-amber-900 font-bold text-xs shrink-0 font-mono">
                                {exp.company?.[0] || 'C'}
                              </div>
                            )}
                            <div className="min-w-0">
                              <span className="font-bold text-xs text-[#1E293B] block leading-snug">
                                {exp.title}
                              </span>
                              {exp.companyUrl ? (
                                <a
                                  href={exp.companyUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[11px] font-semibold text-amber-900 hover:underline inline-flex items-center gap-1"
                                >
                                  <span className="truncate">{exp.company}</span>
                                  <ExternalLink className="w-2.5 h-2.5 shrink-0 opacity-70" />
                                </a>
                              ) : (
                                <span className="text-[11px] font-semibold text-amber-900 block">
                                  {exp.company}
                                </span>
                              )}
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
                      <div key={idx} className="p-3.5 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1.5">
                        <div className="flex items-center gap-2.5">
                          {edu.logo && (
                            <img
                              src={edu.logo}
                              alt={edu.schoolName}
                              className="w-7 h-7 rounded-lg object-contain bg-white border border-amber-200/70 p-0.5 shrink-0"
                            />
                          )}
                          <span className="font-bold text-[#1E293B] block">{edu.schoolName}</span>
                        </div>
                        {(edu.degreeName || edu.fieldOfStudy) && (
                          <div className="text-slate-600 font-medium text-[11px]">
                            {[edu.degreeName, edu.fieldOfStudy].filter(Boolean).join(' • ')}
                          </div>
                        )}
                        {edu.grade && (
                          <span className="text-[10px] font-mono text-emerald-700 block">Grade: {edu.grade}</span>
                        )}
                        {(edu.startDate || edu.endDate) && (
                          <span className="text-[10px] text-slate-400 font-mono block">
                            {edu.startDate || ''} {edu.startDate && edu.endDate ? '–' : ''} {edu.endDate || ''}
                          </span>
                        )}
                        {edu.description && (
                          <p className="text-[10px] text-slate-500 leading-relaxed pt-1 border-t border-slate-200/60">
                            {edu.description}
                          </p>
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
                        {cert.authority && (
                          <span className="text-amber-900 font-semibold text-[11px] block">{cert.authority}</span>
                        )}
                        {cert.licenseNumber && (
                          <span className="text-[10px] font-mono text-slate-500 block">
                            License: {cert.licenseNumber}
                          </span>
                        )}
                        {cert.date && <span className="text-[10px] text-slate-400 font-mono block">{cert.date}</span>}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Projects, Publications, Patents & Honors */}
              {(dossier.projects.length > 0 ||
                dossier.publications.length > 0 ||
                dossier.patents.length > 0 ||
                dossier.awards.length > 0) && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-4">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Layers className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Projects, Publications, Patents &amp; Honors
                    </h3>
                  </div>

                  {dossier.projects.length > 0 && (
                    <div className="space-y-2">
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">
                        Projects ({dossier.projects.length})
                      </span>
                      <div className="space-y-2">
                        {dossier.projects.map((proj, idx) => (
                          <div key={idx} className="p-3 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                            <span className="font-bold text-[#1E293B] block">{proj.title}</span>
                            {proj.description && (
                              <p className="text-[11px] text-[#475569] leading-relaxed">{proj.description}</p>
                            )}
                            {(proj.startDate || proj.endDate) && (
                              <span className="text-[10px] text-slate-400 font-mono block">
                                {proj.startDate || ''} – {proj.endDate || ''}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {dossier.publications.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-amber-100/60">
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">
                        Publications ({dossier.publications.length})
                      </span>
                      <div className="space-y-2">
                        {dossier.publications.map((pub, idx) => (
                          <div key={idx} className="p-3 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                            <span className="font-bold text-[#1E293B] block">{pub.name}</span>
                            {pub.publisher && <span className="text-slate-600 block text-[11px]">{pub.publisher}</span>}
                            {pub.date && <span className="text-[10px] text-slate-400 font-mono block">{pub.date}</span>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {dossier.patents.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-amber-100/60">
                      <span className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1">
                        <FileCode2 className="w-3 h-3 text-amber-700" />
                        <span>Patents ({dossier.patents.length})</span>
                      </span>
                      <div className="space-y-2">
                        {dossier.patents.map((pat, idx) => (
                          <div key={idx} className="p-3 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                            <span className="font-bold text-[#1E293B] block">{pat.title}</span>
                            {(pat.issuer || pat.number) && (
                              <span className="text-slate-600 block text-[11px] font-mono">
                                {[pat.issuer, pat.number].filter(Boolean).join(' • ')}
                              </span>
                            )}
                            {pat.description && <p className="text-[11px] text-slate-600">{pat.description}</p>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {dossier.awards.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-amber-100/60">
                      <span className="text-[10px] uppercase font-bold text-slate-500 block">
                        Honors &amp; Awards ({dossier.awards.length})
                      </span>
                      <div className="space-y-2">
                        {dossier.awards.map((aw, idx) => (
                          <div key={idx} className="p-3 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                            <span className="font-bold text-[#1E293B] block">{aw.title}</span>
                            {aw.issuer && (
                              <span className="text-amber-900 font-medium text-[11px] block">{aw.issuer}</span>
                            )}
                            {aw.date && (
                              <span className="text-[10px] text-slate-400 font-mono block">{aw.date}</span>
                            )}
                            {aw.description && <p className="text-[11px] text-slate-600">{aw.description}</p>}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Courses & Organizations */}
              {(dossier.courses.length > 0 || dossier.organizations.length > 0) && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-4">
                  {dossier.courses.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center space-x-2">
                        <BookOpen className="w-4 h-4 text-amber-700" />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                          Courses ({dossier.courses.length})
                        </h3>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {dossier.courses.map((c, idx) => (
                          <span
                            key={idx}
                            className="px-2.5 py-1 rounded-lg bg-slate-50 border border-amber-200/60 text-slate-800"
                          >
                            {c.name}
                            {c.number ? ` (${c.number})` : ''}
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {dossier.organizations.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-amber-100/60">
                      <div className="flex items-center space-x-2">
                        <Users className="w-4 h-4 text-amber-700" />
                        <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                          Organizations ({dossier.organizations.length})
                        </h3>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        {dossier.organizations.map((org, idx) => (
                          <div key={idx} className="p-3 rounded-xl bg-slate-50/60 border border-amber-200/60">
                            <div className="font-bold text-[#1E293B]">{org.name}</div>
                            {org.position && <div className="text-[11px] text-amber-900">{org.position}</div>}
                            {(org.startDate || org.endDate) && (
                              <div className="text-[10px] text-slate-400 font-mono">
                                {org.startDate || ''} – {org.endDate || 'Present'}
                              </div>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* Languages with Proficiency */}
              {dossier.languagesDetailed.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Globe className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Languages ({dossier.languagesDetailed.length})
                    </h3>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {dossier.languagesDetailed.map((lang, idx) => (
                      <div
                        key={idx}
                        className="px-3 py-1.5 rounded-xl bg-slate-50 border border-amber-200/60 flex items-center gap-2"
                      >
                        <span className="font-bold text-[#1E293B] capitalize">{lang.name}</span>
                        {lang.proficiency && (
                          <span className="text-[10px] text-amber-800 bg-amber-50 px-1.5 py-0.5 rounded font-medium">
                            {lang.proficiency}
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Volunteer Experiences */}
              {dossier.volunteerExperiences.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <HeartHandshake className="w-4 h-4 text-amber-700" />
                    <h3 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Volunteer Experience ({dossier.volunteerExperiences.length})
                    </h3>
                  </div>
                  <div className="space-y-2.5">
                    {dossier.volunteerExperiences.map((vol, idx) => (
                      <div key={idx} className="p-3.5 rounded-xl bg-slate-50/60 border border-amber-200/60 space-y-1">
                        <div className="flex items-start justify-between">
                          <div>
                            <span className="font-bold text-[#1E293B] block">{vol.role}</span>
                            <span className="text-amber-900 font-semibold text-[11px] block">{vol.company}</span>
                          </div>
                          {(vol.startDate || vol.endDate) && (
                            <span className="text-[10px] text-slate-400 font-mono shrink-0">
                              {vol.startDate || ''} – {vol.endDate || 'Present'}
                            </span>
                          )}
                        </div>
                        {vol.cause && <span className="text-[10px] text-slate-500 block">Cause: {vol.cause}</span>}
                        {vol.description && (
                          <p className="text-[11px] text-[#475569] leading-relaxed pt-1 border-t border-amber-100/60 whitespace-pre-line">
                            {vol.description}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          ) : (
            /* SECTION 2: RICH COMPANY INTEL */
            <div className="space-y-6">
              {/* Master Company Header Card */}
              <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-amber-100/80 pb-4">
                  <div className="flex items-center space-x-3.5 min-w-0">
                    {dossier.company.logo ? (
                      <img
                        src={dossier.company.logo}
                        alt={dossier.company.name || 'Company'}
                        className="w-12 h-12 rounded-2xl object-contain bg-white p-1 border border-amber-200/80 shrink-0"
                      />
                    ) : (
                      <div className="w-12 h-12 rounded-2xl bg-amber-50 border border-amber-200/80 flex items-center justify-center text-amber-800 shrink-0">
                        <Building2 className="w-6 h-6" />
                      </div>
                    )}
                    <div className="min-w-0">
                      <h3 className="text-base font-bold text-[#1E293B] truncate">
                        {dossier.company.name || 'Company'}
                      </h3>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-[#64748B] mt-0.5">
                        {dossier.company.domain && (
                          <a
                            href={dossier.company.website || `https://${dossier.company.domain}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-amber-800 hover:underline font-mono inline-flex items-center gap-1"
                          >
                            <span>{dossier.company.domain}</span>
                            <ExternalLink className="w-3 h-3" />
                          </a>
                        )}
                        {dossier.company.foundedYear && (
                          <>
                            <span>•</span>
                            <span>Founded {dossier.company.foundedYear}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-2">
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
                    {dossier.company.crunchbaseUrl && (
                      <a
                        href={dossier.company.crunchbaseUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="px-2.5 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-amber-200/60 text-amber-800 font-bold font-mono"
                        title="Crunchbase Profile"
                      >
                        CB
                      </a>
                    )}
                  </div>
                </div>

                {dossier.company.description && (
                  <p className="text-[#334155] leading-relaxed">{dossier.company.description}</p>
                )}
              </div>

              {/* Core Firmographics & Financial Intelligence */}
              <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950 border-b border-amber-100/80 pb-3">
                  Core Firmographics &amp; Financial Intelligence
                </h4>

                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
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
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Annual Revenue</span>
                    <span className="font-bold text-emerald-800 mt-0.5 block">
                      {dossier.company.revenue || 'Not disclosed'}
                    </span>
                  </div>

                  <div className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60">
                    <span className="text-[10px] text-slate-500 block uppercase font-bold">Est. IT Spend</span>
                    <span className="font-bold text-[#1E293B] mt-0.5 block">
                      {dossier.company.itSpend ? `$${(dossier.company.itSpend / 1e6).toFixed(1)}M/yr` : '—'}
                    </span>
                  </div>

                  {dossier.company.totalFunding !== undefined && (
                    <div className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60">
                      <span className="text-[10px] text-slate-500 block uppercase font-bold">Total Funding</span>
                      <span className="font-bold text-[#1E293B] mt-0.5 block">
                        ${(dossier.company.totalFunding / 1e6).toFixed(1)}M
                      </span>
                    </div>
                  )}

                  {dossier.company.ipoTicker && (
                    <div className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60">
                      <span className="text-[10px] text-slate-500 block uppercase font-bold">IPO Ticker</span>
                      <span className="font-bold text-[#1E293B] font-mono mt-0.5 block">
                        {dossier.company.ipoTicker}
                      </span>
                    </div>
                  )}

                  {dossier.company.headquarters && (
                    <div className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60 col-span-2">
                      <span className="text-[10px] text-slate-500 block uppercase font-bold">Headquarters</span>
                      <span className="font-bold text-[#1E293B] mt-0.5 block truncate">
                        {dossier.company.headquarters}
                      </span>
                    </div>
                  )}
                </div>
              </div>

              {/* Headcount Growth Trajectory */}
              {hasGrowth && g && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <TrendingUp className="w-4 h-4 text-amber-700" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Headcount Growth Trajectory
                    </h4>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    {(
                      [
                        ['1 Month', g.oneMonth],
                        ['3 Months', g.threeMonths],
                        ['6 Months', g.sixMonths],
                        ['1 Year', g.oneYear],
                        ['2 Years', g.twoYears]
                      ] as const
                    )
                      .filter(([, val]) => val !== undefined)
                      .map(([label, val]) => (
                        <div key={label} className="p-3 rounded-xl bg-slate-50/70 border border-amber-200/60 text-center">
                          <span className="text-[10px] text-slate-500 uppercase font-bold block">{label}</span>
                          <span
                            className={`font-bold font-mono text-sm block mt-1 ${
                              (val as number) >= 0 ? 'text-emerald-700' : 'text-rose-700'
                            }`}
                          >
                            {(val as number) >= 0 ? '+' : ''}
                            {val}%
                          </span>
                        </div>
                      ))}
                  </div>
                </div>
              )}

              {/* Tech Stack Badges */}
              {dossier.company.techStack && dossier.company.techStack.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Code2 className="w-4 h-4 text-amber-700" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Detected Enterprise Tech Stack ({dossier.company.techStack.length})
                    </h4>
                  </div>
                  <div className="flex flex-wrap gap-1.5 max-h-56 overflow-y-auto">
                    {dossier.company.techStack.map((t, idx) => (
                      <span
                        key={idx}
                        className="px-2.5 py-1 rounded-lg text-xs font-mono bg-slate-50 text-slate-800 border border-amber-200/60"
                        title={t.category ? `Category: ${t.category}` : undefined}
                      >
                        {t.name}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* Corporate Acquisitions */}
              {dossier.company.acquisitions && dossier.company.acquisitions.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <DollarSign className="w-4 h-4 text-amber-700" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Corporate Acquisitions ({dossier.company.acquisitions.length})
                    </h4>
                  </div>
                  <div className="space-y-2">
                    {dossier.company.acquisitions.map((acq, idx) => (
                      <div
                        key={idx}
                        className="p-3.5 rounded-xl bg-slate-50/60 border border-amber-200/60 flex items-center justify-between"
                      >
                        <div>
                          <span className="font-bold text-[#1E293B] block">{acq.name}</span>
                          {acq.announcedAt && (
                            <span className="text-[10px] text-slate-400 font-mono">
                              Announced {acq.announcedAt}
                            </span>
                          )}
                        </div>
                        {acq.price !== undefined && (
                          <span className="font-mono font-bold text-amber-900 bg-amber-50 px-2 py-0.5 rounded border border-amber-200/60">
                            ${(acq.price / 1e6).toFixed(1)}M
                          </span>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Global Locations */}
              {dossier.company.globalLocations && dossier.company.globalLocations.length > 0 && (
                <div className="p-5 rounded-2xl bg-white border border-amber-200/80 shadow-2xs space-y-3">
                  <div className="flex items-center space-x-2 border-b border-amber-100/80 pb-3">
                    <Globe className="w-4 h-4 text-amber-700" />
                    <h4 className="text-xs font-bold uppercase tracking-wider text-amber-950">
                      Global Locations &amp; Hubs ({dossier.company.globalLocations.length})
                    </h4>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {dossier.company.globalLocations.map((locStr, idx) => (
                      <span
                        key={idx}
                        className="px-3 py-1 rounded-xl bg-slate-50 border border-amber-200/60 font-medium text-slate-700 flex items-center gap-1.5"
                      >
                        <MapPin className="w-3 h-3 text-slate-400" />
                        <span>{locStr}</span>
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
