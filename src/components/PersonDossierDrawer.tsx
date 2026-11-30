import React, { useEffect, useState } from 'react';
import {
  Briefcase,
  CheckCircle2,
  Copy,
  ExternalLink,
  GraduationCap,
  Loader2,
  Mail,
  MessageSquare,
  Phone,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { LinkedInPost, MasterJob, Person } from '@shared/types';
import {
  enrichSinglePerson,
  fetchPersonLinkedInPosts,
  unlockPersonMobile,
  verifyPersonEmail
} from '@/services/dataService';
import { generatePersonalisationHooks } from '@/services/aiService';
import { copyToClipboard } from '@/lib/clipboard';

interface PersonDossierDrawerProps {
  person: Person | null;
  contextJob?: MasterJob | null;
  selectedClientId: string | null;
  onClose: () => void;
  onPersonUpdated: (updated: Person) => void;
}

function isRealFullDossier(person: Person | null): boolean {
  if (!person) return false;
  const raw = person.raw_data || {};
  const prof = raw.profile_data || {};
  const contact = raw.contact_data || {};
  const hasRichArrays =
    (Array.isArray(prof.experiences) && prof.experiences.length > 0) ||
    (Array.isArray(prof.educations) && prof.educations.length > 0) ||
    (Array.isArray(prof.skills) && prof.skills.length > 0) ||
    (Array.isArray(contact.contact_emails) && contact.contact_emails.length > 0);
  const settledEmail =
    Boolean(person.work_email) ||
    person.email_status === 'verified' ||
    person.email_status === 'not_found' ||
    Boolean(raw.permutation_attempted);
  return hasRichArrays && settledEmail;
}

export const PersonDossierDrawer: React.FC<PersonDossierDrawerProps> = ({
  person,
  contextJob,
  selectedClientId,
  onClose,
  onPersonUpdated
}) => {
  const [curr, setCurr] = useState<Person | null>(person);
  const [posts, setPosts] = useState<LinkedInPost[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [verifyingReoon, setVerifyingReoon] = useState(false);
  const [unlockingMobile, setUnlockingMobile] = useState(false);
  const [hooks, setHooks] = useState<Array<{ category: string; content: string }>>([]);
  const [generatingHooks, setGeneratingHooks] = useState(false);

  // V1 auto-unlock behavior: open drawer immediately, enrich via LeadOcean (/v1/people/enrich reveal_email:true),
  // and if LeadOcean has no verified email, automatically trigger Reoon 15-pattern backup verification.
  useEffect(() => {
    setCurr(person);
    setHooks([]);
    setPosts(person?.linkedin_posts || person?.raw_data?.linkedin_posts || []);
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
            toast.success(`Unlocked email: ${latest.work_email}`, { id: `email-${latest.id}` });
          }
        }
      } catch {
        // Proceed to Reoon backup check if LeadOcean didn't populate email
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

  if (!curr) return null;

  const raw = curr.raw_data || {};
  const prof = raw.profile_data || {};
  const contact = raw.contact_data || {};
  const experiences: any[] =
    (Array.isArray(prof.experiences) && prof.experiences.length > 0 ? prof.experiences : null) ||
    contact.contact_current_experiences ||
    contact.experiences ||
    [];
  const educations: any[] = prof.educations || raw.educations || [];
  const skills: string[] = Array.isArray(prof.skills) ? prof.skills : [];

  const handleLoadPosts = async (refresh = false) => {
    setLoadingPosts(true);
    try {
      const res = await fetchPersonLinkedInPosts(curr.id, refresh);
      if (res.posts) {
        setPosts(res.posts);
        toast.success(`Loaded ${res.posts.length} LinkedIn posts`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to fetch LinkedIn posts');
    } finally {
      setLoadingPosts(false);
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
          toast.info('Dossier refreshed — checking Reoon permutations…');
          setVerifyingReoon(true);
          const v = await verifyPersonEmail(merged.id, selectedClientId, {
            allowSafeCatchAll: false,
            forceRetry: true
          });
          setVerifyingReoon(false);
          if (v.verifiedEmail) {
            const updated = { ...merged, work_email: v.verifiedEmail, email_status: 'verified' };
            setCurr(updated);
            onPersonUpdated(updated);
            toast.success(`Verified via Reoon: ${v.verifiedEmail}`);
          } else {
            const updated = { ...merged, email_status: v.emailStatus };
            setCurr(updated);
            onPersonUpdated(updated);
            toast.info(`Email status: ${v.emailStatus}`);
          }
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
      if (res.verifiedEmail) {
        const merged = { ...curr, work_email: res.verifiedEmail, email_status: res.emailStatus };
        setCurr(merged);
        onPersonUpdated(merged);
        toast.success(`Verified email: ${res.verifiedEmail}`);
      } else {
        const merged = { ...curr, email_status: res.emailStatus };
        setCurr(merged);
        onPersonUpdated(merged);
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

  const handleGenerateHooks = async () => {
    setGeneratingHooks(true);
    try {
      const out = await generatePersonalisationHooks({
        jobTitle: contextJob?.title || 'Leadership Role',
        jobDescription: contextJob?.description,
        companyName: curr.company_name || contextJob?.company_name || 'Company',
        companyIndustry: curr.company_industry,
        companyHeadcount: curr.company_linkedin_headcount,
        contactName: curr.full_name,
        contactTitle: curr.title,
        posts
      });
      setHooks(out);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to generate hooks');
    } finally {
      setGeneratingHooks(false);
    }
  };

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-[60] flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
    >
      <div
        data-testid="person-dossier-drawer"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-3xl bg-white h-full shadow-2xl border-l border-amber-200 flex flex-col font-sans"
      >
        {/* Header */}
        <div className="p-5 border-b border-amber-100 flex items-start justify-between gap-3 bg-white">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-12 h-12 rounded-2xl bg-gradient-to-br from-amber-100 to-amber-200/90 border border-amber-300/80 flex items-center justify-center text-amber-900 font-bold text-base font-mono shrink-0">
              {(curr.first_name?.[0] || curr.full_name?.[0] || 'C')}
              {(curr.last_name?.[0] || '')}
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-bold text-[#1E293B] truncate">{curr.full_name}</h2>
                {curr.email_status === 'verified' && curr.work_email && (
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200 flex items-center gap-1">
                    <ShieldCheck className="w-3 h-3" /> Verified
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-600 mt-0.5">{curr.title}</p>
              <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap gap-2">
                {curr.company_name && <span className="font-semibold text-amber-800">{curr.company_name}</span>}
                {curr.location && <span>· {curr.location}</span>}
              </div>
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

        {/* Actions Strip */}
        <div className="px-5 py-3 bg-amber-50/40 border-b border-amber-100 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={verifyingReoon}
            onClick={handleVerifyEmailReoon}
            className="px-3 py-1.5 rounded-xl btn-amber-primary text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {verifyingReoon ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
            {curr.work_email ? 'Re-Verify Email' : 'Verify Email (Reoon)'}
          </button>

          <button
            type="button"
            disabled={enriching}
            onClick={handleDeepEnrich}
            className="px-3 py-1.5 rounded-xl btn-amber-soft text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {enriching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            Refresh LeadOcean Dossier
          </button>

          {!curr.phone && (
            <button
              type="button"
              disabled={unlockingMobile}
              onClick={handleUnlockPhone}
              className="px-3 py-1.5 rounded-xl border border-amber-200 bg-white text-xs font-semibold text-slate-700 hover:border-amber-400 flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              {unlockingMobile ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Phone className="w-3.5 h-3.5 text-amber-600" />}
              Unlock Direct Phone
            </button>
          )}

          {curr.linkedin_url && (
            <a
              href={curr.linkedin_url}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto px-3 py-1.5 rounded-xl border border-[#D0E8FD] bg-[#F0F7FE] text-xs font-semibold text-[#0A66C2] hover:bg-[#0A66C2] hover:text-white flex items-center gap-1"
            >
              LinkedIn Profile <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {(enriching || verifyingReoon) && (
            <div className="px-3.5 py-2.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 flex items-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#D97706] shrink-0" />
              <span className="font-medium">
                {enriching
                  ? 'Unlocking full dossier & contact details via LeadOcean…'
                  : 'Running 15-pattern Reoon email verification backup…'}
              </span>
            </div>
          )}

          {/* Contact Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl border border-amber-200/80 bg-slate-50/60">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Work Email</div>
              {curr.work_email ? (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(curr.work_email!);
                    if (ok) toast.success('Email copied');
                  }}
                  className="mt-1 font-mono font-semibold text-emerald-700 flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{curr.work_email}</span>
                  <Copy className="w-3 h-3 shrink-0" />
                </button>
              ) : (
                <div className="mt-1 text-slate-500">
                  {enriching
                    ? 'Checking LeadOcean…'
                    : verifyingReoon
                    ? 'Verifying permutations via Reoon…'
                    : `Status: ${curr.email_status || 'unverified'}`}
                </div>
              )}
            </div>
            <div className="p-3.5 rounded-xl border border-amber-200/80 bg-slate-50/60">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Direct Phone</div>
              {curr.phone ? (
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(curr.phone!);
                    if (ok) toast.success('Phone copied');
                  }}
                  className="mt-1 font-mono font-semibold text-slate-800 flex items-center gap-1.5 cursor-pointer"
                >
                  <Phone className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                  <span>{curr.phone}</span>
                  <Copy className="w-3 h-3 shrink-0 text-slate-400" />
                </button>
              ) : (
                <div className="mt-1 font-mono text-slate-500 flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-slate-400" />
                  {curr.has_mobile ? 'Click "Unlock Direct Phone" above' : 'Not available'}
                </div>
              )}
            </div>
          </div>

          {/* 4 AI Personalization Hooks (GPT-6 Luna) */}
          <div className="rounded-xl border border-amber-200 bg-amber-50/30 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-amber-600" />
                AI Personalisation Hooks
              </h3>
              <button
                type="button"
                disabled={generatingHooks}
                onClick={handleGenerateHooks}
                className="px-3 py-1 rounded-lg btn-amber-soft text-[11px] flex items-center gap-1 cursor-pointer"
              >
                {generatingHooks ? <Loader2 className="w-3 h-3 animate-spin" /> : <Sparkles className="w-3 h-3" />}
                {hooks.length > 0 ? 'Regenerate' : 'Generate 4 Hooks'}
              </button>
            </div>
            {hooks.length > 0 && (
              <div className="space-y-2">
                {hooks.map((h, i) => (
                  <div key={i} className="p-3 rounded-lg bg-white border border-amber-100 space-y-1">
                    <span className="text-[10px] font-bold uppercase text-amber-800">{h.category}</span>
                    <p className="text-slate-700 leading-relaxed">{h.content}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* LinkedIn Posts */}
          <div className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-bold text-slate-900 flex items-center gap-1.5">
                <MessageSquare className="w-4 h-4 text-amber-600" />
                Recent LinkedIn Activity ({posts.length})
              </h3>
              <button
                type="button"
                disabled={loadingPosts}
                onClick={() => handleLoadPosts(posts.length > 0)}
                className="px-3 py-1 rounded-lg border border-slate-200 hover:bg-amber-50 text-[11px] font-semibold text-slate-700 flex items-center gap-1 cursor-pointer"
              >
                {loadingPosts ? <Loader2 className="w-3 h-3 animate-spin" /> : <RefreshCw className="w-3 h-3" />}
                {posts.length > 0 ? 'Refresh Posts' : 'Fetch Posts'}
              </button>
            </div>
            {posts.length === 0 ? (
              <p className="text-slate-400">Click "Fetch Posts" to pull recent public LinkedIn posts.</p>
            ) : (
              <div className="space-y-2.5 max-h-64 overflow-y-auto">
                {posts.map((p, idx) => (
                  <div key={idx} className="p-3 rounded-lg bg-slate-50 border border-slate-200/80 space-y-1">
                    <div className="flex items-center justify-between text-[10px] text-slate-500">
                      <span>{p.timeAgo || 'Recent'}</span>
                      <span>
                        {p.reactions} reactions · {p.comments} comments
                      </span>
                    </div>
                    <p className="text-slate-700 whitespace-pre-wrap leading-relaxed">{p.text}</p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Career Timeline */}
          {experiences.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-bold text-slate-900 flex items-center gap-1.5">
                <Briefcase className="w-4 h-4 text-amber-600" />
                Career Experience
              </h3>
              <div className="space-y-2">
                {experiences.slice(0, 8).map((exp: any, i: number) => (
                  <div key={i} className="p-3 rounded-xl bg-slate-50 border border-slate-200/80">
                    <div className="font-semibold text-slate-900">{exp.job_title || exp.title || 'Role'}</div>
                    <div className="text-slate-600">{exp.company_name || exp.company || ''}</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Education & Skills */}
          {educations.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-bold text-slate-900 flex items-center gap-1.5">
                <GraduationCap className="w-4 h-4 text-amber-600" />
                Education
              </h3>
              <div className="space-y-1.5">
                {educations.map((ed: any, i: number) => (
                  <div key={i} className="p-2.5 rounded-lg bg-slate-50 border border-slate-200/80">
                    <div className="font-semibold text-slate-800">{ed.school_name || ed.school || 'University'}</div>
                    {ed.degree && <div className="text-slate-500">{ed.degree}</div>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {skills.length > 0 && (
            <div className="space-y-2">
              <h3 className="font-bold text-slate-900">Skills</h3>
              <div className="flex flex-wrap gap-1.5">
                {skills.slice(0, 20).map((s, i) => (
                  <span key={i} className="px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[11px]">
                    {s}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
