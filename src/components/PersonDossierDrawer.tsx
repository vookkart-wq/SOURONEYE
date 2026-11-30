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
  Sparkles,
  UserPlus,
  X
} from 'lucide-react';
import { toast } from 'sonner';
import type { LinkedInPost, MasterJob, Person } from '@shared/types';
import {
  enrichSinglePerson,
  fetchPersonLinkedInPosts,
  unlockPersonToPipeline,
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
  onOpenOutreach: (jobId: string | null, personId: string) => void;
  onPipelineUpdated: () => void;
}

export const PersonDossierDrawer: React.FC<PersonDossierDrawerProps> = ({
  person,
  contextJob,
  selectedClientId,
  onClose,
  onPersonUpdated,
  onOpenOutreach,
  onPipelineUpdated
}) => {
  const [curr, setCurr] = useState<Person | null>(person);
  const [posts, setPosts] = useState<LinkedInPost[]>([]);
  const [loadingPosts, setLoadingPosts] = useState(false);
  const [enriching, setEnriching] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [hooks, setHooks] = useState<Array<{ category: string; content: string }>>([]);
  const [generatingHooks, setGeneratingHooks] = useState(false);

  useEffect(() => {
    setCurr(person);
    setHooks([]);
    setPosts(person?.linkedin_posts || person?.raw_data?.linkedin_posts || []);
  }, [person?.id]);

  if (!curr) return null;

  const raw = curr.raw_data || {};
  const prof = raw.profile_data || {};
  const contact = raw.contact_data || {};
  const experiences: any[] = contact.contact_current_experiences || contact.experiences || prof.experiences || [];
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
        onPipelineUpdated();
        toast.success('Full dossier & contact unlocked via LeadOcean');
      }
    } catch (err: any) {
      toast.error(err?.message || 'LeadOcean enrichment failed');
    } finally {
      setEnriching(false);
    }
  };

  const handleVerifyEmail = async () => {
    setVerifying(true);
    try {
      const res = await verifyPersonEmail(curr.id, selectedClientId, {
        allowSafeCatchAll: true,
        unlockToPipeline: Boolean(selectedClientId)
      });
      if (res.verifiedEmail) {
        const merged = { ...curr, work_email: res.verifiedEmail, email_status: res.emailStatus };
        setCurr(merged);
        onPersonUpdated(merged);
        onPipelineUpdated();
        toast.success(`Verified email: ${res.verifiedEmail}`);
      } else {
        toast.info(`Verification result: ${res.emailStatus}`);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Email verification failed');
    } finally {
      setVerifying(false);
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

  const handleAddToPipeline = async () => {
    if (!selectedClientId) {
      toast.error('Select a client workspace first.');
      return;
    }
    try {
      await unlockPersonToPipeline(curr.id, selectedClientId, 'new_lead', 'dossier');
      toast.success(`${curr.full_name} added to Pipeline`);
      onPipelineUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to add to pipeline');
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/35 backdrop-blur-[1px]">
      <div className="w-full max-w-2xl bg-white h-full shadow-2xl border-l border-amber-200 flex flex-col">
        {/* Header */}
        <div className="p-5 border-b border-amber-100 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 className="text-lg font-bold text-slate-900">{curr.full_name}</h2>
            <p className="text-xs text-slate-600 mt-0.5">{curr.title}</p>
            <div className="text-[11px] text-slate-500 mt-1 flex flex-wrap gap-2">
              {curr.company_name && <span className="font-semibold text-amber-800">{curr.company_name}</span>}
              {curr.location && <span>· {curr.location}</span>}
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

        {/* Contact & Actions Strip */}
        <div className="px-5 py-3 bg-amber-50/40 border-b border-amber-100 flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={verifying}
            onClick={handleVerifyEmail}
            className="px-3 py-1.5 rounded-xl btn-amber-primary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {verifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Mail className="w-3.5 h-3.5" />}
            {curr.work_email ? 'Re-Verify Email' : 'Find Email (15-Pattern)'}
          </button>

          <button
            type="button"
            disabled={enriching}
            onClick={handleDeepEnrich}
            className="px-3 py-1.5 rounded-xl btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
          >
            {enriching ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            LeadOcean Deep Enrich
          </button>

          <button
            type="button"
            onClick={handleAddToPipeline}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer"
          >
            <UserPlus className="w-3.5 h-3.5" />
            Pipeline
          </button>

          <button
            type="button"
            onClick={() => onOpenOutreach(contextJob?.id || null, curr.id)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-medium text-slate-700 flex items-center gap-1.5 cursor-pointer"
          >
            <Sparkles className="w-3.5 h-3.5 text-amber-600" />
            Outreach Studio
          </button>

          {curr.linkedin_url && (
            <a
              href={curr.linkedin_url}
              target="_blank"
              rel="noopener noreferrer"
              className="ml-auto px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs text-slate-600 hover:text-amber-700 flex items-center gap-1"
            >
              LinkedIn <ExternalLink className="w-3 h-3" />
            </a>
          )}
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {/* Verified Contact Info */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60">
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
                <div className="mt-1 text-slate-500">Status: {curr.email_status || 'unverified'}</div>
              )}
            </div>
            <div className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/60">
              <div className="text-[10px] font-bold uppercase tracking-wider text-slate-400">Direct Phone</div>
              <div className="mt-1 font-mono text-slate-800 flex items-center gap-1.5">
                <Phone className="w-3.5 h-3.5 text-slate-400" />
                {curr.phone || (curr.has_mobile ? 'Available via LeadOcean Enrich' : 'Not available')}
              </div>
            </div>
          </div>

          {/* 4 AI Personalization Hooks */}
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
              <p className="text-slate-400">Click "Fetch Posts" to pull recent public LinkedIn posts for warm hooks.</p>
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
