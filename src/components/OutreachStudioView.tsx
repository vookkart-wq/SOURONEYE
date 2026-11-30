import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Loader2,
  Send,
  Sparkles,
  UserCheck
} from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import type { MasterJob, Person } from '@shared/types';
import {
  fetchPersonLinkedInPosts,
  unlockPersonToPipeline,
  updateLeadStage
} from '@/services/dataService';
import {
  generateOutreachPitch,
  type AiPortalType,
  type PitchStrategy,
  type PitchTone
} from '@/services/aiService';
import { copyToClipboard } from '@/lib/clipboard';

interface OutreachStudioViewProps {
  selectedClientId: string | null;
  initialJobId: string | null;
  initialPersonId: string | null;
  onPipelineUpdated: () => void;
}

export const OutreachStudioView: React.FC<OutreachStudioViewProps> = ({
  selectedClientId,
  initialJobId,
  initialPersonId,
  onPipelineUpdated
}) => {
  const [jobs, setJobs] = useState<MasterJob[]>([]);
  const [people, setPeople] = useState<Person[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>(initialJobId || '');
  const [selectedPersonId, setSelectedPersonId] = useState<string>(initialPersonId || '');

  const [strategy, setStrategy] = useState<PitchStrategy>('executive_peer');
  const [tone, setTone] = useState<PitchTone>('direct_executive');
  const [portal, setPortal] = useState<AiPortalType>('openai');

  const [includeTeaser, setIncludeTeaser] = useState(false);
  const [teaserTitle, setTeaserTitle] = useState('');
  const [teaserExp, setTeaserExp] = useState('7+ years');
  const [teaserSkills, setTeaserSkills] = useState('');

  const [generating, setGenerating] = useState(false);
  const [subjectLines, setSubjectLines] = useState<string[]>([]);
  const [selectedSubjectIdx, setSelectedSubjectIdx] = useState(0);
  const [body, setBody] = useState('');
  const [followUp, setFollowUp] = useState('');

  useEffect(() => {
    if (initialJobId) setSelectedJobId(initialJobId);
    if (initialPersonId) setSelectedPersonId(initialPersonId);
  }, [initialJobId, initialPersonId]);

  useEffect(() => {
    const loadContext = async () => {
      const jobsQuery = selectedClientId
        ? supabase
            .from('master_jobs')
            .select('*, master_companies!inner(name, client_tams!inner(client_id))')
            .eq('master_companies.client_tams.client_id', selectedClientId)
            .order('posted_date', { ascending: false })
            .limit(40)
        : supabase
            .from('master_jobs')
            .select('*, master_companies(name)')
            .order('posted_date', { ascending: false })
            .limit(40);

      const { data: jData } = await jobsQuery;
      const mappedJobs = (jData || []).map((r: any) => ({
        ...r,
        company_name: r.master_companies?.name || r.company_name
      }));
      setJobs(mappedJobs);
      if (!selectedJobId && mappedJobs.length > 0) setSelectedJobId(mappedJobs[0].id);

      let pQuery = supabase
        .from('people')
        .select('*, master_companies(name)')
        .order('created_at', { ascending: false })
        .limit(60);
      if (initialPersonId) {
        const { data: one } = await supabase
          .from('people')
          .select('*, master_companies(name)')
          .eq('id', initialPersonId)
          .maybeSingle();
        const { data: list } = await pQuery;
        const combined = [...(one ? [one] : []), ...(list || []).filter((x: any) => x.id !== initialPersonId)];
        setPeople(
          combined.map((p: any) => ({ ...p, company_name: p.master_companies?.name }))
        );
      } else {
        const { data: list } = await pQuery;
        const mapped = (list || []).map((p: any) => ({ ...p, company_name: p.master_companies?.name }));
        setPeople(mapped);
        if (!selectedPersonId && mapped.length > 0) setSelectedPersonId(mapped[0].id);
      }
    };
    loadContext();
  }, [selectedClientId]);

  const activeJob = jobs.find((j) => j.id === selectedJobId);
  const activePerson = people.find((p) => p.id === selectedPersonId);

  const handleGenerate = async () => {
    if (!activeJob || !activePerson) {
      toast.error('Select both a Job Requisition and a Decision Maker');
      return;
    }
    setGenerating(true);
    try {
      let posts = activePerson.raw_data?.linkedin_posts || [];
      if (posts.length === 0 && activePerson.linkedin_url) {
        const postRes = await fetchPersonLinkedInPosts(activePerson.id, false).catch(() => null);
        if (postRes?.posts) posts = postRes.posts;
      }

      const result = await generateOutreachPitch({
        jobTitle: activeJob.title,
        jobLocation: activeJob.location,
        jobDescription: activeJob.description,
        companyName: activeJob.company_name || activePerson.company_name || 'Company',
        contactName: activePerson.full_name,
        contactTitle: activePerson.title,
        posts,
        strategy,
        tone,
        portal,
        candidateTeaser: includeTeaser
          ? { title: teaserTitle, yearsExperience: teaserExp, skills: teaserSkills }
          : undefined
      });
      setSubjectLines(result.subjectLines);
      setSelectedSubjectIdx(0);
      setBody(result.body);
      setFollowUp(result.followUp);
      toast.success('Outreach sequence generated');
    } catch (err: any) {
      toast.error(err?.message || 'Pitch generation failed');
    } finally {
      setGenerating(false);
    }
  };

  const handlePushToPipeline = async () => {
    if (!selectedClientId || !activePerson) {
      toast.error('Select a client workspace and decision maker first');
      return;
    }
    try {
      const res = await unlockPersonToPipeline(activePerson.id, selectedClientId, 'contacted', 'outreach_studio');
      if ((res as any)?.record?.id) {
        await updateLeadStage((res as any).record.id, 'contacted');
      }
      toast.success(`${activePerson.full_name} moved to Contacted in Pipeline`);
      onPipelineUpdated();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update pipeline');
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
      {/* Left Pane: Target Context & Controls */}
      <div className="bg-white rounded-2xl border border-amber-200/80 p-5 space-y-4 text-xs">
        <div className="flex items-center gap-2 border-b border-amber-100 pb-3">
          <Sparkles className="w-5 h-5 text-amber-600" />
          <div>
            <h2 className="text-sm font-bold text-slate-900">Executive Outreach Studio</h2>
            <p className="text-slate-500">Role-specific AI sequences grounded in JD signals &amp; LinkedIn activity</p>
          </div>
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">Target Requisition</label>
          <select
            value={selectedJobId}
            onChange={(e) => setSelectedJobId(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-amber-500"
          >
            {jobs.map((j) => (
              <option key={j.id} value={j.id}>
                {j.company_name} — {j.title}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block font-semibold text-slate-700 mb-1">Decision Maker</label>
          <select
            value={selectedPersonId}
            onChange={(e) => setSelectedPersonId(e.target.value)}
            className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white focus:outline-none focus:border-amber-500"
          >
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.full_name} — {p.title} ({p.company_name || 'Company'})
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Psychological Angle</label>
            <select
              value={strategy}
              onChange={(e) => setStrategy(e.target.value as PitchStrategy)}
              className="w-full px-3 py-2 rounded-xl border border-slate-200 bg-white"
            >
              <option value="executive_peer">Executive Peer</option>
              <option value="talent_partner">Talent Partner (Pain-Point)</option>
              <option value="candidate_intro">Candidate Intro (Bench Pitch)</option>
              <option value="concise_inmail">Concise LinkedIn InMail</option>
            </select>
          </div>

          <div>
            <label className="block font-semibold text-slate-700 mb-1">Tone &amp; AI Portal</label>
            <div className="grid grid-cols-2 gap-1.5">
              <select
                value={tone}
                onChange={(e) => setTone(e.target.value as PitchTone)}
                className="px-2 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="direct_executive">Direct</option>
                <option value="consultative">Consultative</option>
                <option value="concise">Ultra-Short</option>
              </select>
              <select
                value={portal}
                onChange={(e) => setPortal(e.target.value as AiPortalType)}
                className="px-2 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="openai">OpenAI</option>
                <option value="deepseek">DeepSeek</option>
                <option value="openrouter">OpenRouter</option>
                <option value="bitdeer">Bitdeer</option>
                <option value="deepinfra">DeepInfra</option>
              </select>
            </div>
          </div>
        </div>

        <label className="flex items-center gap-2 font-medium text-slate-700 cursor-pointer pt-1">
          <input
            type="checkbox"
            checked={includeTeaser}
            onChange={(e) => setIncludeTeaser(e.target.checked)}
            className="rounded border-amber-300 text-amber-600"
          />
          Include anonymized candidate teaser (MPC)
        </label>

        {includeTeaser && (
          <div className="p-3 rounded-xl bg-amber-50/50 border border-amber-200 space-y-2">
            <input
              type="text"
              value={teaserTitle}
              onChange={(e) => setTeaserTitle(e.target.value)}
              placeholder="Candidate headline (e.g. Staff Distributed Systems Engineer)"
              className="w-full px-3 py-1.5 rounded-lg border border-slate-200 bg-white"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={teaserExp}
                onChange={(e) => setTeaserExp(e.target.value)}
                placeholder="Years experience"
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white"
              />
              <input
                type="text"
                value={teaserSkills}
                onChange={(e) => setTeaserSkills(e.target.value)}
                placeholder="Core stack (Go, Rust, K8s)"
                className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white"
              />
            </div>
          </div>
        )}

        <button
          type="button"
          disabled={generating || !activeJob || !activePerson}
          onClick={handleGenerate}
          className="w-full py-2.5 px-4 rounded-xl btn-amber-primary text-xs flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
        >
          {generating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Sparkles className="w-4 h-4" />}
          Generate Personalized Outreach
        </button>
      </div>

      {/* Right Pane: Generated Output */}
      <div className="bg-white rounded-2xl border border-amber-200/80 p-5 space-y-4 text-xs flex flex-col">
        <div className="flex items-center justify-between border-b border-amber-100 pb-3">
          <div className="flex items-center gap-2 font-bold text-sm text-slate-900">
            <UserCheck className="w-4 h-4 text-amber-600" />
            Generated Message
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              disabled={!body}
              onClick={async () => {
                const subj = subjectLines[selectedSubjectIdx] || '';
                const ok = await copyToClipboard(`Subject: ${subj}\n\n${body}`);
                if (ok) toast.success('Copied subject & email');
              }}
              className="px-3 py-1.5 rounded-lg btn-amber-soft flex items-center gap-1 cursor-pointer disabled:opacity-40"
            >
              <Copy className="w-3.5 h-3.5" />
              Copy
            </button>
            <button
              type="button"
              onClick={handlePushToPipeline}
              className="px-3 py-1.5 rounded-lg btn-amber-primary flex items-center gap-1 cursor-pointer"
            >
              <Send className="w-3.5 h-3.5" />
              Mark Contacted
            </button>
          </div>
        </div>

        {subjectLines.length > 0 && (
          <div className="space-y-1.5">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Subject Line Options
            </div>
            <div className="space-y-1">
              {subjectLines.map((s, idx) => (
                <button
                  key={idx}
                  type="button"
                  onClick={() => setSelectedSubjectIdx(idx)}
                  className={`w-full text-left px-3 py-2 rounded-lg border flex items-center gap-2 cursor-pointer ${
                    selectedSubjectIdx === idx
                      ? 'bg-amber-50 border-amber-300 font-semibold text-amber-950'
                      : 'bg-slate-50 border-slate-200 text-slate-700'
                  }`}
                >
                  {selectedSubjectIdx === idx && <CheckCircle2 className="w-3.5 h-3.5 text-amber-600 shrink-0" />}
                  <span>{s}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex-1 flex flex-col gap-3">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Opening Email
            </label>
            <textarea
              rows={9}
              value={body}
              onChange={(e) => setBody(e.target.value)}
              placeholder="Click 'Generate Personalized Outreach' to draft an executive message…"
              className="w-full p-3 rounded-xl border border-slate-200 text-xs leading-relaxed focus:outline-none focus:border-amber-500"
            />
          </div>

          {followUp && (
            <div>
              <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
                Day-3 Follow-Up
              </label>
              <textarea
                rows={4}
                value={followUp}
                onChange={(e) => setFollowUp(e.target.value)}
                className="w-full p-3 rounded-xl border border-slate-200 text-xs leading-relaxed bg-slate-50/70 focus:outline-none focus:border-amber-500"
              />
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
