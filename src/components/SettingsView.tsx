import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  Copy,
  Database,
  Edit3,
  KeyRound,
  Loader2,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  Server,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  Sparkles,
  Target,
  Trash2,
  UserPlus,
  Users,
  X,
  Zap
} from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { apiJson } from '@/services/apiClient';
import {
  createClientWorkspace,
  deleteClientWorkspace,
  fetchClientsWithStats,
  fetchDailyRadarRuns,
  fetchDailyRadarSchedule,
  recoverDailyRadarLock,
  triggerDailyRadarNow,
  updateClientWorkspace,
  updateDailyRadarSchedule
} from '@/services/dataService';
import {
  DEFAULT_MODELS,
  DEFAULT_SOURCING_SYSTEM_PROMPT,
  discoverAiPortalModels,
  fetchAiPriorityCascade,
  fetchServerPortalsStatus,
  getCustomSourcingPrompt,
  isCustomSourcingPromptActive,
  resetCustomSourcingPrompt,
  saveAiPriorityCascade,
  saveCustomSourcingPrompt,
  testAiPortalConnection,
  type AiPortalType
} from '@/services/aiService';
import { copyToClipboard } from '@/lib/clipboard';
import type {
  AiPortalTier,
  AuthUser,
  Client,
  DailyRadarSchedule,
  IngestionSettings,
  RadarSweepRun
} from '@shared/types';

export type SettingsTab = 'general' | 'agencies' | 'team' | 'ai' | 'ingestion' | 'platform';

interface SettingsViewProps {
  initialTab?: SettingsTab;
  selectedClientId: string | null;
  clients: Client[];
  currentUser: AuthUser | null;
  viewMode?: 'admin' | 'client';
  onRefreshClients: () => void;
  onSelectClient: (clientId: string | null) => void;
}

const ALL_SENIORITY_LEVELS: Array<{ id: string; label: string; description: string }> = [
  { id: 'founder', label: 'Founder', description: 'Founders, Co-Founders, Equity Owners' },
  { id: 'owner', label: 'Owner', description: 'Business Owners & Majority Stakeholders' },
  { id: 'partner', label: 'Partner', description: 'Managing Partners & General Partners' },
  { id: 'c_suite', label: 'C-Suite / Executive', description: 'CEO, CTO, COO, CFO, CRO, CMO' },
  { id: 'vp', label: 'Vice President', description: 'VPs and Senior VPs of functional teams' },
  { id: 'director', label: 'Director', description: 'Directors and Senior Directors' },
  { id: 'head', label: 'Head of Department', description: 'Head of Engineering, Head of Talent, etc.' },
  { id: 'manager', label: 'Manager / Lead', description: 'Team Leads, Engineering Managers, Supervisors' },
  { id: 'senior', label: 'Senior Staff / Specialist', description: 'Senior, Staff, Principal individual contributors' },
  { id: 'mid_level', label: 'Mid-Level', description: 'Mid-level individual contributors (2–5 yrs experience)' },
  { id: 'entry', label: 'Entry Level', description: 'Junior, Associate, Graduate recruits' },
  { id: 'intern', label: 'Intern / Trainee', description: 'Interns, Co-ops, Fellows, Apprentices' }
];

const DEFAULT_INGESTION: IngestionSettings = {
  maxContactsPerCompany: 1000,
  filterMode: 'exclude',
  excludeSeniorities: ['intern', 'entry'],
  includeSeniorities: []
};

const PORTAL_META: Record<AiPortalType, { name: string; defaultModels: string[] }> = {
  openai: {
    name: 'OpenAI',
    defaultModels: ['gpt-6-luna', 'gpt-4o', 'gpt-4o-mini', 'o3-mini']
  },
  deepseek: {
    name: 'DeepSeek',
    defaultModels: ['deepseek-chat', 'deepseek-reasoner']
  },
  openrouter: {
    name: 'OpenRouter',
    defaultModels: ['openai/gpt-6-luna', 'anthropic/claude-3.7-sonnet', 'google/gemini-2.5-pro']
  },
  bitdeer: {
    name: 'Bitdeer AI',
    defaultModels: ['deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct']
  },
  deepinfra: {
    name: 'DeepInfra',
    defaultModels: ['meta-llama/Meta-Llama-3.1-70B-Instruct', 'Qwen/Qwen2.5-72B-Instruct']
  }
};

const ALL_PORTALS: AiPortalType[] = ['openai', 'deepseek', 'openrouter', 'bitdeer', 'deepinfra'];

export const SettingsView: React.FC<SettingsViewProps> = ({
  initialTab = 'general',
  selectedClientId,
  clients,
  currentUser,
  viewMode,
  onRefreshClients,
  onSelectClient
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const isSuperAdmin = currentUser?.role === 'super_admin';
  const isAgencyAdmin = currentUser?.role === 'agency_admin';
  const canManageTeam = isSuperAdmin || isAgencyAdmin;
  const effectiveViewMode: 'admin' | 'client' = viewMode || (isSuperAdmin ? 'admin' : 'client');

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // ── 1. General Profile (localStorage) ───────────────────────────────────────
  const profileStorageKey = `souroneye_user_profile_${currentUser?.id || 'default'}`;
  const [profile, setProfile] = useState(() => {
    const defaults = {
      fullName: currentUser?.fullName || '',
      email: currentUser?.email || '',
      role: currentUser?.role === 'super_admin' ? 'Platform Operator' : 'Managing Partner',
      organizationName: currentUser?.clientName || 'Souron Eye',
      domain: '',
      focusArea: ''
    };
    if (typeof window === 'undefined') return defaults;
    try {
      const saved = localStorage.getItem(profileStorageKey);
      return saved ? { ...defaults, ...JSON.parse(saved) } : defaults;
    } catch {
      return defaults;
    }
  });

  const handleSaveProfile = (e: React.FormEvent) => {
    e.preventDefault();
    try {
      localStorage.setItem(profileStorageKey, JSON.stringify(profile));
      toast.success('Profile preferences saved locally');
    } catch {
      toast.error('Failed to save profile preferences');
    }
  };

  // ── 2. Agencies State ───────────────────────────────────────────────────────
  const [agencies, setAgencies] = useState<Array<Client & { tamCount: number; usersCount: number }>>([]);
  const [newAgencyName, setNewAgencyName] = useState('');
  const [newAgencySlug, setNewAgencySlug] = useState('');
  const [creatingAgency, setCreatingAgency] = useState(false);
  const [editingAgencyId, setEditingAgencyId] = useState<string | null>(null);
  const [editAgencyName, setEditAgencyName] = useState('');
  const [editAgencySlug, setEditAgencySlug] = useState('');
  const [savingAgencyEdit, setSavingAgencyEdit] = useState(false);

  // ── 3. Team State ───────────────────────────────────────────────────────────
  const [teamMembers, setTeamMembers] = useState<any[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<'agency_admin' | 'recruiter' | 'hiring_manager'>('recruiter');
  const [inviteClientId, setInviteClientId] = useState<string>(
    (!isSuperAdmin ? currentUser?.clientId : selectedClientId) || clients[0]?.id || ''
  );
  const [invitePassword, setInvitePassword] = useState('');
  const [lastInviteLink, setLastInviteLink] = useState('');
  const [inviting, setInviting] = useState(false);

  // ── 4. AI Cascade & Sourcing Prompt State ───────────────────────────────────
  const [portalStatus, setPortalStatus] = useState<Record<string, { configured: boolean; displayMask: string }>>({});
  const [cascadeTiers, setCascadeTiers] = useState<AiPortalTier[]>(() =>
    ALL_PORTALS.map((portal, idx) => ({
      portal,
      tier: idx + 1,
      enabled: portal === 'openai',
      model: DEFAULT_MODELS[portal]
    }))
  );
  const [savingCascade, setSavingCascade] = useState(false);
  const [discoveredModels, setDiscoveredModels] = useState<Record<string, string[]>>({});
  const [discoveringPortal, setDiscoveringPortal] = useState<string | null>(null);
  const [testingPortal, setTestingPortal] = useState<string | null>(null);
  const [portalTestResults, setPortalTestResults] = useState<
    Record<string, { ok: boolean; latencyMs: number; message: string; details?: any }>
  >({});

  const [promptScopeClientId, setPromptScopeClientId] = useState<string>(selectedClientId || '');
  const [sourcingPromptText, setSourcingPromptText] = useState<string>(() =>
    getCustomSourcingPrompt(selectedClientId)
  );
  const [savingPrompt, setSavingPrompt] = useState(false);
  const [copiedPrompt, setCopiedPrompt] = useState(false);

  // ── 5. Ingestion State ──────────────────────────────────────────────────────
  const [ingestionClientId, setIngestionClientId] = useState<string>(
    selectedClientId || clients[0]?.id || ''
  );
  const [ingestionSettings, setIngestionSettings] = useState<IngestionSettings>(DEFAULT_INGESTION);
  const [savingIngestion, setSavingIngestion] = useState(false);

  // ── 6. Platform & Radar Scheduler State ─────────────────────────────────────
  const [radarSchedule, setRadarSchedule] = useState<DailyRadarSchedule | null>(null);
  const [radarRuns, setRadarRuns] = useState<RadarSweepRun[]>([]);
  const [autoWorkerEnabled, setAutoWorkerEnabled] = useState<boolean | null>(null);
  const [customHoursInput, setCustomHoursInput] = useState('24');
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [triggeringRadar, setTriggeringRadar] = useState(false);
  const [recoveringLock, setRecoveringLock] = useState(false);
  const [proxyTestIp, setProxyTestIp] = useState('');
  const [testingProxy, setTestingProxy] = useState(false);

  useEffect(() => {
    if (!isSuperAdmin && currentUser?.clientId) {
      setInviteClientId(currentUser.clientId);
    } else if (selectedClientId) {
      setInviteClientId(selectedClientId);
    } else if (!inviteClientId && clients[0]?.id) {
      setInviteClientId(clients[0].id);
    }
  }, [isSuperAdmin, currentUser?.clientId, selectedClientId, clients, inviteClientId]);

  useEffect(() => {
    const target = selectedClientId || clients[0]?.id || '';
    if (target && !ingestionClientId) setIngestionClientId(target);
  }, [selectedClientId, clients, ingestionClientId]);

  useEffect(() => {
    const targetClient = clients.find((c) => c.id === ingestionClientId);
    if (targetClient?.ingestion_settings) {
      const s = targetClient.ingestion_settings as any;
      setIngestionSettings({
        maxContactsPerCompany: typeof s.maxContactsPerCompany === 'number' ? s.maxContactsPerCompany : 1000,
        filterMode: s.filterMode === 'include' ? 'include' : s.filterMode === 'none' ? 'none' : 'exclude',
        includeSeniorities: Array.isArray(s.includeSeniorities || s.includedSeniorities)
          ? s.includeSeniorities || s.includedSeniorities
          : [],
        excludeSeniorities: Array.isArray(s.excludeSeniorities || s.excludedSeniorities)
          ? s.excludeSeniorities || s.excludedSeniorities
          : ['intern', 'entry']
      });
    } else {
      setIngestionSettings(DEFAULT_INGESTION);
    }
  }, [ingestionClientId, clients]);

  useEffect(() => {
    const targetClient = promptScopeClientId ? clients.find((c) => c.id === promptScopeClientId) : null;
    const dbPrompt = targetClient?.ai_settings?.sourcing_prompt;
    if (typeof dbPrompt === 'string' && dbPrompt.trim()) {
      setSourcingPromptText(dbPrompt);
    } else {
      setSourcingPromptText(getCustomSourcingPrompt(promptScopeClientId || null));
    }
  }, [promptScopeClientId, clients]);

  const loadAgencies = useCallback(() => {
    if (!isSuperAdmin) return;
    fetchClientsWithStats().then(setAgencies).catch(() => {});
  }, [isSuperAdmin]);

  const loadTeam = useCallback(() => {
    if (!canManageTeam) return;
    let q = supabase.from('client_users').select('*, clients(name)').order('created_at', { ascending: false });
    if (!isSuperAdmin && currentUser?.clientId) {
      q = q.eq('client_id', currentUser.clientId);
    } else if (selectedClientId) {
      q = q.eq('client_id', selectedClientId);
    }
    q.then(({ data }) => setTeamMembers(data || []));
  }, [canManageTeam, isSuperAdmin, currentUser?.clientId, selectedClientId]);

  const loadPlatformData = useCallback(() => {
    if (!isSuperAdmin) return;
    fetchServerPortalsStatus().then(setPortalStatus).catch(() => {});
    fetchDailyRadarSchedule()
      .then((cfg) => {
        setRadarSchedule(cfg);
        if (cfg?.intervalHours) setCustomHoursInput(String(cfg.intervalHours));
      })
      .catch(() => {});
    fetchDailyRadarRuns()
      .then((res) => setRadarRuns(res.runs || []))
      .catch(() => {});
    fetch('/api/health')
      .then((r) => r.json())
      .then((d) => setAutoWorkerEnabled(Boolean(d?.autoWorkerEnabled)))
      .catch(() => {});
  }, [isSuperAdmin]);

  useEffect(() => {
    if (activeTab === 'agencies') loadAgencies();
    if (activeTab === 'team') loadTeam();
    if (activeTab === 'ai') {
      fetchServerPortalsStatus().then(setPortalStatus).catch(() => {});
      if (isSuperAdmin) {
        fetchAiPriorityCascade()
          .then((res) => {
            if (Array.isArray(res?.tiers) && res.tiers.length > 0) {
              const existingMap = new Map(res.tiers.map((t) => [t.portal, t]));
              const merged: AiPortalTier[] = [...res.tiers];
              for (const portal of ALL_PORTALS) {
                if (!existingMap.has(portal)) {
                  merged.push({
                    portal,
                    tier: merged.length + 1,
                    enabled: false,
                    model: DEFAULT_MODELS[portal]
                  });
                }
              }
              setCascadeTiers(merged);
            }
          })
          .catch(() => {});
      }
    }
    if (activeTab === 'platform') {
      loadPlatformData();
      const id = setInterval(loadPlatformData, 15000);
      return () => clearInterval(id);
    }
  }, [activeTab, isSuperAdmin, loadAgencies, loadTeam, loadPlatformData]);

  // ── Agencies Handlers ───────────────────────────────────────────────────────
  const handleCreateAgency = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgencyName.trim()) return;
    setCreatingAgency(true);
    try {
      await createClientWorkspace(newAgencyName.trim(), newAgencySlug.trim() || undefined);
      setNewAgencyName('');
      setNewAgencySlug('');
      toast.success('Agency workspace created');
      loadAgencies();
      onRefreshClients();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create agency');
    } finally {
      setCreatingAgency(false);
    }
  };

  const handleSaveAgencyEdit = async (agencyId: string) => {
    if (!editAgencyName.trim()) {
      toast.error('Workspace name cannot be empty');
      return;
    }
    setSavingAgencyEdit(true);
    try {
      await updateClientWorkspace(agencyId, {
        name: editAgencyName.trim(),
        ...(editAgencySlug.trim() ? { slug: editAgencySlug.trim() } : {})
      });
      setEditingAgencyId(null);
      toast.success('Workspace updated');
      loadAgencies();
      onRefreshClients();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update workspace');
    } finally {
      setSavingAgencyEdit(false);
    }
  };

  // ── Team Handlers ───────────────────────────────────────────────────────────
  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetClientId = isSuperAdmin ? inviteClientId : currentUser?.clientId || '';
    if (!targetClientId) {
      toast.error('Select a client workspace');
      return;
    }
    setInviting(true);
    setLastInviteLink('');
    try {
      const res = await apiJson<{ inviteUrl?: string }>('/api/team/invite', {
        method: 'POST',
        body: JSON.stringify({
          clientId: targetClientId,
          email: inviteEmail,
          fullName: inviteName,
          role: isSuperAdmin ? inviteRole : inviteRole === 'hiring_manager' ? 'hiring_manager' : 'recruiter',
          initialPassword: invitePassword || undefined
        })
      });
      setInviteEmail('');
      setInviteName('');
      setInvitePassword('');
      if (res.inviteUrl) {
        setLastInviteLink(res.inviteUrl);
        toast.success('Member invited! Copy the one-time login link below.');
      } else {
        toast.success('Member created with password and activated!');
      }
      loadTeam();
    } catch (err: any) {
      toast.error(err?.message || 'Invite failed');
    } finally {
      setInviting(false);
    }
  };

  const handleReissueLink = async (userId: string) => {
    try {
      const res = await apiJson<{ inviteUrl: string }>('/api/team/reissue', {
        method: 'POST',
        body: JSON.stringify({ userId })
      });
      if (res.inviteUrl) {
        setLastInviteLink(res.inviteUrl);
        toast.success('Generated fresh invite link');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Failed to reissue invite');
    }
  };

  // ── AI Cascade Handlers ─────────────────────────────────────────────────────
  const moveCascadeTier = (idx: number, dir: 'up' | 'down') => {
    const target = dir === 'up' ? idx - 1 : idx + 1;
    if (target < 0 || target >= cascadeTiers.length) return;
    const next = [...cascadeTiers];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    setCascadeTiers(next.map((t, i) => ({ ...t, tier: i + 1 })));
  };

  const handleDiscoverModels = async (portal: AiPortalType) => {
    setDiscoveringPortal(portal);
    try {
      const res = await discoverAiPortalModels(portal);
      if (res.models?.length) {
        setDiscoveredModels((prev) => ({ ...prev, [portal]: res.models }));
        toast.success(`Discovered ${res.models.length} live models for ${PORTAL_META[portal].name}`);
      } else {
        toast.info(`No additional models returned for ${portal}`);
      }
    } catch (err: any) {
      toast.error(err?.message || `Failed to discover ${portal} models`);
    } finally {
      setDiscoveringPortal(null);
    }
  };

  const handleTestPortal = async (portal: string, model?: string) => {
    setTestingPortal(portal);
    try {
      const res = await testAiPortalConnection(portal, model);
      setPortalTestResults((prev) => ({ ...prev, [portal]: res }));
      if (res.ok) {
        toast.success(`${portal.toUpperCase()} healthy (${res.latencyMs}ms): ${res.message}`);
      } else {
        toast.error(`${portal.toUpperCase()} check failed: ${res.message}`);
      }
    } catch (err: any) {
      toast.error(err?.message || `Ping failed for ${portal}`);
    } finally {
      setTestingPortal(null);
    }
  };

  const handleSaveCascade = async () => {
    setSavingCascade(true);
    try {
      const res = await saveAiPriorityCascade({
        tiers: cascadeTiers.map((t, idx) => ({ ...t, tier: idx + 1 })),
        enableDeterministicFallback: true
      });
      if (res?.tiers) setCascadeTiers(res.tiers);
      toast.success('AI Priority Cascade saved');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save AI cascade');
    } finally {
      setSavingCascade(false);
    }
  };

  const handleSaveSourcingPrompt = async () => {
    if (!sourcingPromptText.trim()) return;
    setSavingPrompt(true);
    try {
      saveCustomSourcingPrompt(sourcingPromptText, promptScopeClientId || null);
      if (promptScopeClientId) {
        const client = clients.find((c) => c.id === promptScopeClientId);
        await updateClientWorkspace(promptScopeClientId, {
          ai_settings: {
            ...(client?.ai_settings || {}),
            sourcing_prompt: sourcingPromptText.trim()
          }
        });
        onRefreshClients();
      }
      toast.success('Decision-Maker Sourcing Prompt saved');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save sourcing prompt');
    } finally {
      setSavingPrompt(false);
    }
  };

  const handleResetSourcingPrompt = async () => {
    resetCustomSourcingPrompt(promptScopeClientId || null);
    setSourcingPromptText(DEFAULT_SOURCING_SYSTEM_PROMPT);
    if (promptScopeClientId) {
      const client = clients.find((c) => c.id === promptScopeClientId);
      const nextAi = { ...(client?.ai_settings || {}) };
      delete nextAi.sourcing_prompt;
      await updateClientWorkspace(promptScopeClientId, { ai_settings: nextAi }).catch(() => {});
      onRefreshClients();
    }
    toast.success('Reset sourcing prompt to default');
  };

  // ── Ingestion Handlers ──────────────────────────────────────────────────────
  const getSeniorityStatus = (lvlId: string): 'green' | 'red' | 'gray' => {
    if (ingestionSettings.filterMode === 'include' && ingestionSettings.includeSeniorities.includes(lvlId)) {
      return 'green';
    }
    if (ingestionSettings.filterMode === 'exclude' && ingestionSettings.excludeSeniorities.includes(lvlId)) {
      return 'red';
    }
    return 'gray';
  };

  const toggleGreenSeniority = (lvlId: string) => {
    setIngestionSettings((prev) => {
      const current = prev.filterMode === 'include' ? prev.includeSeniorities : [];
      const nextInclude = current.includes(lvlId) ? current.filter((x) => x !== lvlId) : [...current, lvlId];
      return {
        ...prev,
        filterMode: nextInclude.length > 0 ? 'include' : 'none',
        includeSeniorities: nextInclude,
        excludeSeniorities: []
      };
    });
  };

  const toggleRedSeniority = (lvlId: string) => {
    setIngestionSettings((prev) => {
      const current = prev.filterMode === 'exclude' ? prev.excludeSeniorities : [];
      const nextExclude = current.includes(lvlId) ? current.filter((x) => x !== lvlId) : [...current, lvlId];
      return {
        ...prev,
        filterMode: nextExclude.length > 0 ? 'exclude' : 'none',
        excludeSeniorities: nextExclude,
        includeSeniorities: []
      };
    });
  };

  const handleSaveIngestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!ingestionClientId) {
      toast.error('Select a client workspace to save ingestion settings');
      return;
    }
    setSavingIngestion(true);
    try {
      await updateClientWorkspace(ingestionClientId, { ingestion_settings: ingestionSettings });
      onRefreshClients();
      toast.success('Ingestion limits & seniority filter saved');
    } catch (err: any) {
      toast.error(err?.message || 'Failed to save ingestion settings');
    } finally {
      setSavingIngestion(false);
    }
  };

  // ── Platform / Radar Scheduler Handlers ─────────────────────────────────────
  const handleToggleRadarEnabled = async (enabled: boolean) => {
    setSavingSchedule(true);
    try {
      const next = await updateDailyRadarSchedule({ enabled });
      setRadarSchedule(next);
      toast.success(`Daily Radar auto-schedule ${next.enabled ? 'enabled' : 'paused'}`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update schedule');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleSetRadarInterval = async (hours: number) => {
    const clamped = Math.min(168, Math.max(1, Math.round(hours || 24)));
    setSavingSchedule(true);
    try {
      const next = await updateDailyRadarSchedule({ intervalHours: clamped });
      setRadarSchedule(next);
      setCustomHoursInput(String(clamped));
      toast.success(`Radar interval updated to every ${clamped}h`);
    } catch (err: any) {
      toast.error(err?.message || 'Failed to update interval');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleTriggerRadarNow = async () => {
    setTriggeringRadar(true);
    try {
      await triggerDailyRadarNow({ concurrency: 15 });
      toast.success('Manual Daily Radar sweep started on server');
      loadPlatformData();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to start sweep');
    } finally {
      setTriggeringRadar(false);
    }
  };

  const handleRecoverLock = async () => {
    setRecoveringLock(true);
    try {
      const res = await recoverDailyRadarLock();
      if (res.ok) {
        toast.success('Daily Radar lock recovered and reset to idle');
        loadPlatformData();
      } else {
        toast.error(res.message || 'Could not recover lock');
      }
    } catch (err: any) {
      toast.error(err?.message || 'Recovery failed');
    } finally {
      setRecoveringLock(false);
    }
  };

  const handleTestProxy = async () => {
    setTestingProxy(true);
    try {
      const res = await fetch('/api/linkedin-cache?url=https://api.ipify.org?format=json', {
        credentials: 'include'
      });
      const text = await res.text();
      setProxyTestIp(text);
      toast.success('Residential proxy reachable');
    } catch (err: any) {
      toast.error(err?.message || 'Proxy check failed');
    } finally {
      setTestingProxy(false);
    }
  };

  const tabs: Array<{ id: SettingsTab; label: string; icon: React.ReactNode; hidden?: boolean }> = [
    { id: 'general', label: 'Profile', icon: <Settings className="w-3.5 h-3.5" /> },
    {
      id: 'agencies',
      label: 'Client Workspaces',
      icon: <Building2 className="w-3.5 h-3.5" />,
      hidden: !isSuperAdmin || effectiveViewMode !== 'admin'
    },
    { id: 'team', label: 'Team & Invites', icon: <Users className="w-3.5 h-3.5" />, hidden: !canManageTeam },
    { id: 'ai', label: 'AI & Prompts', icon: <Sparkles className="w-3.5 h-3.5" /> },
    {
      id: 'ingestion',
      label: 'Contact Ingestion',
      icon: <Database className="w-3.5 h-3.5" />,
      hidden: !isSuperAdmin || effectiveViewMode !== 'admin'
    },
    {
      id: 'platform',
      label: 'Platform & Radar',
      icon: <Server className="w-3.5 h-3.5" />,
      hidden: !isSuperAdmin || effectiveViewMode !== 'admin'
    }
  ];

  const isRunningSweep = radarSchedule?.status === 'running';
  let nextRunText = 'Not scheduled';
  if (radarSchedule?.enabled && radarSchedule?.nextRunAt) {
    const diffMs = new Date(radarSchedule.nextRunAt).getTime() - Date.now();
    if (diffMs <= 0) {
      nextRunText = isRunningSweep ? 'Executing now…' : 'Due momentarily';
    } else {
      const diffHrs = Math.floor(diffMs / (3600 * 1000));
      const diffMins = Math.floor((diffMs % (3600 * 1000)) / 60000);
      nextRunText =
        diffHrs > 0
          ? `in ${diffHrs}h ${diffMins}m (${new Date(radarSchedule.nextRunAt).toLocaleTimeString([], {
              hour: '2-digit',
              minute: '2-digit'
            })})`
          : `in ${diffMins} minutes`;
    }
  }

  return (
    <div className="space-y-5 pb-10">
      {/* Sub-navigation */}
      <div className="bg-white rounded-2xl border border-amber-200/80 p-2 flex flex-wrap gap-1.5">
        {tabs
          .filter((t) => !t.hidden)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors ${
                activeTab === t.id ? 'btn-amber-primary' : 'text-slate-600 hover:bg-amber-50'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
      </div>

      {/* ── TAB 1: General Profile ───────────────────────────────────────────── */}
      {activeTab === 'general' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <form
            onSubmit={handleSaveProfile}
            className="lg:col-span-2 bg-white rounded-2xl border border-amber-200/80 p-6 space-y-5 text-xs"
          >
            <div className="border-b border-amber-100 pb-3">
              <h3 className="text-sm font-bold text-slate-900">Personal &amp; Operator Profile</h3>
              <p className="text-slate-500 mt-0.5">
                Stored locally in your browser for personalized workspace preferences.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={profile.fullName}
                  onChange={(e) => setProfile({ ...profile, fullName: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Email Address</label>
                <input
                  type="email"
                  required
                  value={profile.email}
                  onChange={(e) => setProfile({ ...profile, email: e.target.value })}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Role / Title</label>
                <input
                  type="text"
                  value={profile.role}
                  onChange={(e) => setProfile({ ...profile, role: e.target.value })}
                  placeholder="e.g. Managing Partner"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Organization Name</label>
                <input
                  type="text"
                  value={profile.organizationName}
                  onChange={(e) => setProfile({ ...profile, organizationName: e.target.value })}
                  placeholder="e.g. Apex Search Partners"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Company Domain</label>
                <input
                  type="text"
                  value={profile.domain}
                  onChange={(e) => setProfile({ ...profile, domain: e.target.value })}
                  placeholder="e.g. apexsearch.com"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Practice / Focus Area</label>
                <input
                  type="text"
                  value={profile.focusArea}
                  onChange={(e) => setProfile({ ...profile, focusArea: e.target.value })}
                  placeholder="e.g. AI Infrastructure, Robotics, GTM"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
                />
              </div>
            </div>

            <div className="flex justify-end pt-2">
              <button type="submit" className="px-4 py-2 rounded-xl btn-amber-primary cursor-pointer">
                Save Profile
              </button>
            </div>
          </form>

          <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4 text-xs h-fit">
            <h3 className="text-sm font-bold text-slate-900">Authenticated Account</h3>
            <div className="space-y-3">
              <div>
                <div className="text-slate-500">Account Name</div>
                <div className="font-semibold text-slate-900 mt-0.5">{currentUser?.fullName}</div>
              </div>
              <div>
                <div className="text-slate-500">Login Email</div>
                <div className="font-semibold text-slate-900 mt-0.5">{currentUser?.email}</div>
              </div>
              <div>
                <div className="text-slate-500">Access Role</div>
                <div className="inline-block mt-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 font-mono uppercase text-[10px] font-bold text-amber-800">
                  {currentUser?.role}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Assigned Workspace</div>
                <div className="font-semibold text-slate-900 mt-0.5">
                  {currentUser?.clientName || 'Master Platform'}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── TAB 2: Client Workspaces ─────────────────────────────────────────── */}
      {activeTab === 'agencies' && isSuperAdmin && (
        <div className="space-y-4 text-xs">
          <form
            onSubmit={handleCreateAgency}
            className="bg-white rounded-2xl border border-amber-200/80 p-5 flex flex-wrap gap-3 items-end"
          >
            <div className="flex-1 min-w-[220px]">
              <label className="block font-semibold text-slate-700 mb-1">New Agency Client Name</label>
              <input
                type="text"
                required
                value={newAgencyName}
                onChange={(e) => {
                  const val = e.target.value;
                  setNewAgencyName(val);
                  if (!newAgencySlug || newAgencySlug === newAgencyName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, '')) {
                    setNewAgencySlug(val.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/(^-|-$)/g, ''));
                  }
                }}
                placeholder="e.g. Horizon Search Group"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div className="w-full sm:w-56">
              <label className="block font-semibold text-slate-700 mb-1">Optional Custom Slug</label>
              <input
                type="text"
                value={newAgencySlug}
                onChange={(e) => setNewAgencySlug(e.target.value)}
                placeholder="horizon-search"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 font-mono focus:outline-none focus:border-amber-500"
              />
            </div>
            <button
              type="submit"
              disabled={creatingAgency}
              className="px-4 py-2 rounded-xl btn-amber-primary flex items-center gap-1.5 cursor-pointer"
            >
              {creatingAgency ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Plus className="w-3.5 h-3.5" />}
              Create Workspace
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-amber-200/80 divide-y divide-slate-100">
            {agencies.map((a) => {
              const isEditing = editingAgencyId === a.id;
              return (
                <div key={a.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  {isEditing ? (
                    <div className="flex-1 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={editAgencyName}
                        onChange={(e) => setEditAgencyName(e.target.value)}
                        className="px-3 py-1.5 rounded-lg border border-amber-300 font-semibold text-slate-900 min-w-[200px]"
                        placeholder="Workspace Name"
                      />
                      <input
                        type="text"
                        value={editAgencySlug}
                        onChange={(e) => setEditAgencySlug(e.target.value)}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 font-mono text-slate-700 w-44"
                        placeholder="slug"
                      />
                      <button
                        type="button"
                        disabled={savingAgencyEdit}
                        onClick={() => handleSaveAgencyEdit(a.id)}
                        className="px-3 py-1.5 rounded-lg bg-amber-600 text-white font-semibold cursor-pointer flex items-center gap-1"
                      >
                        {savingAgencyEdit ? <Loader2 className="w-3 h-3 animate-spin" /> : <Check className="w-3 h-3" />}
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingAgencyId(null)}
                        className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-slate-600 cursor-pointer"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-bold text-slate-900">{a.name}</span>
                        <span className="px-2 py-0.5 rounded text-[10px] font-mono bg-slate-100 text-slate-600 border border-slate-200">
                          {a.slug}
                        </span>
                        {selectedClientId === a.id && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-200">
                            Active Scope
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 mt-0.5">
                        {a.tamCount.toLocaleString()} TAM companies · {a.usersCount} users · Created{' '}
                        {new Date(a.created_at).toLocaleDateString()}
                      </div>
                    </div>
                  )}

                  {!isEditing && (
                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => {
                          onSelectClient(a.id);
                          toast.success(`Switched scope to ${a.name}`);
                        }}
                        className="px-3 py-1.5 rounded-lg btn-amber-soft cursor-pointer"
                      >
                        Switch Scope
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInviteClientId(a.id);
                          setActiveTab('team');
                        }}
                        className="px-3 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold cursor-pointer"
                      >
                        Team ({a.usersCount})
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingAgencyId(a.id);
                          setEditAgencyName(a.name);
                          setEditAgencySlug(a.slug);
                        }}
                        className="p-2 rounded-lg border border-slate-200 text-slate-500 hover:text-amber-700 hover:bg-amber-50 cursor-pointer"
                        title="Rename / Edit Workspace"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!confirm(`Delete workspace "${a.name}"?`)) return;
                          await deleteClientWorkspace(a.id);
                          loadAgencies();
                          onRefreshClients();
                          toast.success('Workspace deleted');
                        }}
                        className="p-2 rounded-lg border border-slate-200 text-slate-400 hover:text-red-600 cursor-pointer"
                        title="Delete Workspace"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── TAB 3: Team & Invites ────────────────────────────────────────────── */}
      {activeTab === 'team' && canManageTeam && (
        <div className="space-y-4 text-xs">
          <form
            onSubmit={handleInviteMember}
            className="bg-white rounded-2xl border border-amber-200/80 p-5 space-y-3"
          >
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
              <UserPlus className="w-4 h-4 text-amber-600" />
              Provision Client / Team Login (Invite-Only)
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
              {isSuperAdmin ? (
                <select
                  value={inviteClientId}
                  onChange={(e) => setInviteClientId(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
                >
                  {clients.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              ) : (
                <div className="px-3 py-2 rounded-xl border border-amber-200 bg-amber-50/50 text-amber-950 font-semibold truncate flex items-center">
                  {currentUser?.clientName || 'Your Workspace'}
                </div>
              )}

              <input
                type="text"
                required
                value={inviteName}
                onChange={(e) => setInviteName(e.target.value)}
                placeholder="Full Name"
                className="px-3 py-2 rounded-xl border border-slate-200"
              />
              <input
                type="email"
                required
                value={inviteEmail}
                onChange={(e) => setInviteEmail(e.target.value)}
                placeholder="Email Address"
                className="px-3 py-2 rounded-xl border border-slate-200"
              />
              <select
                value={inviteRole}
                onChange={(e) => setInviteRole(e.target.value as any)}
                className="px-3 py-2 rounded-xl border border-slate-200 bg-white"
              >
                <option value="recruiter">Recruiter</option>
                <option value="hiring_manager">Hiring Manager</option>
                {isSuperAdmin && <option value="agency_admin">Agency Admin</option>}
              </select>
              <input
                type="password"
                value={invitePassword}
                onChange={(e) => setInvitePassword(e.target.value)}
                placeholder="Optional initial password (8+)"
                className="px-3 py-2 rounded-xl border border-slate-200"
              />
            </div>

            <button
              type="submit"
              disabled={inviting}
              className="px-4 py-2 rounded-xl btn-amber-primary inline-flex items-center gap-1.5 cursor-pointer"
            >
              {inviting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
              Create User &amp; Generate Access
            </button>

            {lastInviteLink && (
              <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] text-emerald-900 truncate">{lastInviteLink}</span>
                <button
                  type="button"
                  onClick={async () => {
                    const ok = await copyToClipboard(lastInviteLink);
                    if (ok) toast.success('Invite link copied');
                  }}
                  className="px-2.5 py-1 rounded bg-white border border-emerald-300 text-emerald-800 flex items-center gap-1 shrink-0 cursor-pointer"
                >
                  <Copy className="w-3 h-3" />
                  Copy Link
                </button>
              </div>
            )}
          </form>

          <div className="bg-white rounded-2xl border border-amber-200/80 divide-y divide-slate-100">
            {teamMembers.map((m) => {
              const canModifyMember =
                m.role !== 'super_admin' &&
                (isSuperAdmin ||
                  (isAgencyAdmin && m.client_id === currentUser?.clientId && m.role !== 'agency_admin' && m.id !== currentUser?.id));

              return (
                <div key={m.id} className="p-4 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-bold text-slate-900">
                      {m.full_name || m.email}{' '}
                      <span className="text-[10px] uppercase font-mono px-2 py-0.5 rounded bg-amber-50 text-amber-800 ml-1">
                        {m.role}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {m.email} · {m.clients?.name || 'Platform'} · status: {m.status}
                    </div>
                  </div>
                  {canModifyMember && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => handleReissueLink(m.id)}
                        className="px-2.5 py-1.5 rounded-lg btn-amber-soft inline-flex items-center gap-1 cursor-pointer"
                      >
                        <KeyRound className="w-3 h-3" />
                        New Invite Link
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!window.confirm(`Remove team member ${m.email}? This deletes their login immediately.`)) {
                            return;
                          }
                          try {
                            await apiJson(`/api/team/member/${m.id}`, { method: 'DELETE' });
                            loadTeam();
                            toast.success('Member removed');
                          } catch (err: any) {
                            toast.error(err?.message || 'Failed to remove member');
                          }
                        }}
                        className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-red-600 cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── TAB 4: AI Portals, Cascade & Sourcing Prompt ─────────────────────── */}
      {activeTab === 'ai' && (
        <div className="space-y-5 text-xs">
          {isSuperAdmin && effectiveViewMode === 'admin' ? (
            <>
              {/* Priority & Cascading Failover Engine */}
              <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-5">
                <div className="border-b border-amber-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Sparkles className="w-4 h-4 text-amber-600" />
                      <span>Platform AI Priority &amp; Cascading Failover Engine</span>
                    </h3>
                    <p className="text-slate-500 mt-0.5">
                      Server-managed keys (.env). Tier 1 OpenAI defaults to <code className="font-mono text-amber-800">gpt-6-luna</code>.
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={savingCascade}
                    onClick={handleSaveCascade}
                    className="px-4 py-2 rounded-xl btn-amber-primary flex items-center gap-1.5 cursor-pointer self-start sm:self-auto"
                  >
                    {savingCascade ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
                    Save Priority Cascade
                  </button>
                </div>

                <div className="space-y-2.5">
                  {cascadeTiers.map((row, idx) => {
                    const isConfigured = Boolean(portalStatus[row.portal]?.configured);
                    const enabledRank = cascadeTiers.slice(0, idx + 1).filter((r) => r.enabled).length;
                    const modelOptions = Array.from(
                      new Set([
                        row.model,
                        ...(PORTAL_META[row.portal]?.defaultModels || []),
                        ...(discoveredModels[row.portal] || [])
                      ])
                    ).filter(Boolean);
                    const testResult = portalTestResults[row.portal];

                    return (
                      <div
                        key={row.portal}
                        className={`flex flex-col lg:flex-row lg:items-center justify-between p-3.5 rounded-xl border gap-3 ${
                          row.enabled ? 'bg-white border-amber-200/90' : 'bg-slate-50/70 border-dashed border-slate-200 opacity-70'
                        }`}
                      >
                        <div className="flex items-center gap-2 min-w-[200px]">
                          <div className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => moveCascadeTier(idx, 'up')}
                              disabled={idx === 0}
                              className="p-1 rounded hover:bg-slate-100 text-slate-500 disabled:opacity-20 cursor-pointer"
                            >
                              <ChevronUp className="w-4 h-4" />
                            </button>
                            <button
                              type="button"
                              onClick={() => moveCascadeTier(idx, 'down')}
                              disabled={idx === cascadeTiers.length - 1}
                              className="p-1 rounded hover:bg-slate-100 text-slate-500 disabled:opacity-20 cursor-pointer"
                            >
                              <ChevronDown className="w-4 h-4" />
                            </button>
                          </div>

                          {row.enabled ? (
                            <span
                              className={`text-[10px] font-bold uppercase px-2.5 py-1 rounded-md ${
                                enabledRank === 1
                                  ? 'bg-amber-500 text-white'
                                  : enabledRank === 2
                                  ? 'bg-blue-600 text-white'
                                  : 'bg-slate-700 text-white'
                              }`}
                            >
                              {enabledRank === 1 ? 'Tier 1 · Primary' : `Tier ${enabledRank} · Fallback`}
                            </span>
                          ) : (
                            <span className="text-[10px] font-semibold uppercase px-2 py-0.5 rounded bg-slate-200 text-slate-500">
                              Standby
                            </span>
                          )}
                        </div>

                        <div className="flex items-center gap-2 min-w-[150px]">
                          <span
                            className={`h-2.5 w-2.5 rounded-full shrink-0 ${
                              isConfigured ? 'bg-emerald-500' : 'bg-slate-300'
                            }`}
                          />
                          <div>
                            <div className="font-bold text-slate-900">{PORTAL_META[row.portal]?.name || row.portal}</div>
                            <div className={`text-[10px] ${isConfigured ? 'text-emerald-700 font-semibold' : 'text-slate-400'}`}>
                              {isConfigured ? portalStatus[row.portal]?.displayMask || 'Live in .env' : 'Not configured'}
                            </div>
                          </div>
                        </div>

                        <div className="flex-1 max-w-md w-full">
                          <select
                            value={row.model}
                            disabled={!row.enabled}
                            onChange={(e) => {
                              const nextModel = e.target.value;
                              setCascadeTiers((prev) =>
                                prev.map((t, i) => (i === idx ? { ...t, model: nextModel } : t))
                              );
                            }}
                            className="w-full px-3 py-1.5 rounded-xl border border-slate-200 bg-slate-50 font-mono text-slate-800 disabled:opacity-50"
                          >
                            {modelOptions.map((m) => (
                              <option key={m} value={m}>
                                {m}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="flex items-center gap-2 flex-wrap">
                          <button
                            type="button"
                            disabled={!isConfigured || discoveringPortal === row.portal}
                            onClick={() => handleDiscoverModels(row.portal)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          >
                            <RefreshCw className={`w-3 h-3 text-amber-600 ${discoveringPortal === row.portal ? 'animate-spin' : ''}`} />
                            Discover
                          </button>

                          <button
                            type="button"
                            disabled={!isConfigured || testingPortal === row.portal}
                            onClick={() => handleTestPortal(row.portal, row.model)}
                            className="px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                          >
                            {testingPortal === row.portal ? 'Pinging…' : 'Ping'}
                          </button>

                          {testResult && (
                            <span
                              className={`text-[10px] font-bold px-2 py-0.5 rounded ${
                                testResult.ok ? 'bg-emerald-50 text-emerald-700 border border-emerald-200' : 'bg-red-50 text-red-700 border border-red-200'
                              }`}
                              title={testResult.message}
                            >
                              {testResult.ok ? `✓ ${testResult.latencyMs}ms` : '✗ Error'}
                            </span>
                          )}

                          <button
                            type="button"
                            onClick={() =>
                              setCascadeTiers((prev) =>
                                prev.map((t, i) => (i === idx ? { ...t, enabled: !t.enabled } : t))
                              )
                            }
                            className={`px-3 py-1 rounded-lg text-[11px] font-bold cursor-pointer ${
                              row.enabled
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-slate-100 text-slate-500 border border-slate-200'
                            }`}
                          >
                            {row.enabled ? 'Enabled' : 'Disabled'}
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Decision-Maker Sourcing Prompt Editor (NO Outreach Hooks) */}
              <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4">
                <div className="border-b border-amber-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                      <Target className="w-4 h-4 text-amber-600" />
                      <span>Decision-Maker Sourcing Prompt</span>
                    </h3>
                    <p className="text-slate-500 mt-0.5">
                      Governs GPT-6 Luna hiring authority selection. Supports <code className="font-mono text-amber-800">{'{{MAX_BACKUPS}}'}</code> placeholder and per-client overrides.
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <select
                      value={promptScopeClientId}
                      onChange={(e) => setPromptScopeClientId(e.target.value)}
                      className="px-3 py-1.5 rounded-xl border border-amber-200 bg-white font-semibold text-slate-700"
                    >
                      <option value="">Global Default Prompt</option>
                      {clients.map((c) => (
                        <option key={c.id} value={c.id}>
                          Override: {c.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={async () => {
                        const ok = await copyToClipboard(sourcingPromptText);
                        if (ok) {
                          setCopiedPrompt(true);
                          toast.success('Prompt copied');
                          setTimeout(() => setCopiedPrompt(false), 1800);
                        }
                      }}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      {copiedPrompt ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                      {copiedPrompt ? 'Copied' : 'Copy'}
                    </button>
                    {(isCustomSourcingPromptActive(promptScopeClientId || null) ||
                      sourcingPromptText.trim() !== DEFAULT_SOURCING_SYSTEM_PROMPT.trim()) && (
                      <button
                        type="button"
                        onClick={handleResetSourcingPrompt}
                        className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold flex items-center gap-1 cursor-pointer"
                      >
                        <RotateCcw className="w-3.5 h-3.5" />
                        Reset Default
                      </button>
                    )}
                  </div>
                </div>

                <textarea
                  value={sourcingPromptText}
                  onChange={(e) => setSourcingPromptText(e.target.value)}
                  rows={14}
                  spellCheck={false}
                  className="w-full p-4 rounded-xl border border-amber-200/80 bg-[#F8FAFC] focus:bg-white focus:outline-none focus:border-amber-500 font-mono text-xs leading-relaxed text-slate-800"
                />

                <div className="flex items-center justify-between pt-2">
                  <span className="text-[11px] text-slate-500">
                    {sourcingPromptText.length.toLocaleString()} characters · Executed against anonymous company rosters
                  </span>
                  <button
                    type="button"
                    disabled={savingPrompt || !sourcingPromptText.trim()}
                    onClick={handleSaveSourcingPrompt}
                    className="px-4 py-2 rounded-xl btn-amber-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {savingPrompt ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
                    Save Sourcing Prompt
                  </button>
                </div>
              </div>
            </>
          ) : (
            <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4">
              <div className="flex items-center gap-2">
                <ShieldCheck className="w-5 h-5 text-emerald-600" />
                <div>
                  <h3 className="text-sm font-bold text-slate-900">Server-Managed AI Portals</h3>
                  <p className="text-slate-500">
                    All AI keys live strictly on the server (.env) and are never exposed to the browser.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                {ALL_PORTALS.map((p) => {
                  const info = portalStatus[p];
                  return (
                    <div key={p} className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-1">
                      <div className="font-bold uppercase text-slate-800">{p}</div>
                      {info?.configured ? (
                        <div className="text-emerald-700 font-mono text-[11px] flex items-center gap-1">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {info.displayMask}
                        </div>
                      ) : (
                        <div className="text-slate-400">Not configured in server .env</div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ── TAB 5: Contact Ingestion & Seniority ─────────────────────────────── */}
      {activeTab === 'ingestion' && isSuperAdmin && effectiveViewMode === 'admin' && (
        <form onSubmit={handleSaveIngestion} className="space-y-5 text-xs">
          <div className="bg-white rounded-2xl border border-amber-200/80 p-4 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Target Workspace Ingestion Policy</h3>
              <p className="text-slate-500">Configure roster caps and 12-tier seniority filtering per workspace.</p>
            </div>
            <select
              value={ingestionClientId}
              onChange={(e) => setIngestionClientId(e.target.value)}
              className="px-3 py-2 rounded-xl border border-amber-200 bg-white font-semibold text-slate-800"
            >
              {clients.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </div>

          {/* Max Contacts Slider */}
          <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-amber-100 pb-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Database className="w-4 h-4 text-amber-600" />
                  Max Contacts Per Company
                </h4>
                <p className="text-slate-500 mt-0.5">
                  Limits how many contacts LeadOcean ingests per company with active requisitions.
                </p>
              </div>
              <div className="text-right">
                <div className="font-mono font-bold text-sm text-slate-900">
                  {ingestionSettings.maxContactsPerCompany} people
                </div>
                <div className="font-mono text-[11px] text-slate-500">
                  {Math.ceil(ingestionSettings.maxContactsPerCompany / 100)} pages · $
                  {(Math.ceil(ingestionSettings.maxContactsPerCompany / 100) * 0.05).toFixed(2)} est.
                </div>
              </div>
            </div>

            <input
              type="range"
              min={100}
              max={1000}
              step={100}
              value={ingestionSettings.maxContactsPerCompany}
              onChange={(e) =>
                setIngestionSettings((prev) => ({
                  ...prev,
                  maxContactsPerCompany: parseInt(e.target.value, 10)
                }))
              }
              className="w-full h-2 bg-slate-200 rounded-lg appearance-none cursor-pointer accent-amber-600"
            />
            <div className="flex justify-between text-[10px] font-mono text-slate-500">
              <span>100</span>
              <span>300</span>
              <span>500</span>
              <span>800</span>
              <span>1,000</span>
            </div>
          </div>

          {/* 12-Tier Seniority Switchboard */}
          <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4">
            <div className="border-b border-amber-100 pb-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Sliders className="w-4 h-4 text-amber-600" />
                  12-Tier Seniority Switchboard
                </h4>
                <p className="text-slate-500 mt-0.5">
                  Click <strong className="text-emerald-700">✓</strong> to whitelist exclusively, or{' '}
                  <strong className="text-rose-700">✕</strong> to blacklist roles.
                </p>
              </div>

              <span className="px-2.5 py-1 rounded-full text-[11px] font-mono font-bold bg-slate-50 text-slate-700 border border-amber-200/80 self-start sm:self-auto">
                {ingestionSettings.filterMode === 'include' && ingestionSettings.includeSeniorities.length > 0
                  ? `${ingestionSettings.includeSeniorities.length} Targeted Exclusively`
                  : ingestionSettings.filterMode === 'exclude' && ingestionSettings.excludeSeniorities.length > 0
                  ? `${ingestionSettings.excludeSeniorities.length} Excluded`
                  : 'No Restriction (All 12 Tiers)'}
              </span>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() =>
                  setIngestionSettings((p) => ({
                    ...p,
                    filterMode: 'none',
                    includeSeniorities: [],
                    excludeSeniorities: []
                  }))
                }
                className="px-3 py-1.5 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <RotateCcw className="w-3 h-3" />
                Reset to Unrestricted
              </button>
              <button
                type="button"
                onClick={() =>
                  setIngestionSettings((p) => ({
                    ...p,
                    filterMode: 'exclude',
                    includeSeniorities: [],
                    excludeSeniorities: ['intern', 'entry']
                  }))
                }
                className="px-3 py-1.5 rounded-lg bg-rose-50 hover:bg-rose-100 text-rose-800 border border-rose-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ShieldAlert className="w-3 h-3" />
                Default: Block Intern &amp; Entry
              </button>
              <button
                type="button"
                onClick={() =>
                  setIngestionSettings((p) => ({
                    ...p,
                    filterMode: 'include',
                    includeSeniorities: ['founder', 'owner', 'partner', 'c_suite', 'vp', 'director', 'head'],
                    excludeSeniorities: []
                  }))
                }
                className="px-3 py-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-200 font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Target className="w-3 h-3" />
                Target Leadership Only
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {ALL_SENIORITY_LEVELS.map((lvl) => {
                const status = getSeniorityStatus(lvl.id);
                return (
                  <div
                    key={lvl.id}
                    className={`p-3.5 rounded-xl border flex items-center justify-between gap-3 ${
                      status === 'green'
                        ? 'bg-emerald-50/50 border-emerald-300'
                        : status === 'red'
                        ? 'bg-rose-50/50 border-rose-300'
                        : 'bg-white border-amber-200/80'
                    }`}
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-slate-900">{lvl.label}</span>
                        <span
                          className={`text-[9px] font-mono font-bold px-1.5 py-0.5 rounded ${
                            status === 'green'
                              ? 'bg-emerald-100 text-emerald-800'
                              : status === 'red'
                              ? 'bg-rose-100 text-rose-700'
                              : 'bg-slate-100 text-slate-500'
                          }`}
                        >
                          {status === 'green' ? 'TARGETED' : status === 'red' ? 'BLOCKED' : 'UNRESTRICTED'}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate mt-0.5">{lvl.description}</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => toggleGreenSeniority(lvl.id)}
                        className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer ${
                          status === 'green'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-slate-100 text-slate-400 hover:text-emerald-700 border border-slate-200'
                        }`}
                        title="Target this seniority"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => toggleRedSeniority(lvl.id)}
                        className={`w-7 h-7 rounded-lg flex items-center justify-center cursor-pointer ${
                          status === 'red'
                            ? 'bg-rose-600 text-white'
                            : 'bg-slate-100 text-slate-400 hover:text-rose-700 border border-slate-200'
                        }`}
                        title="Exclude this seniority"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="p-3 rounded-xl bg-amber-50/70 border border-amber-200 text-[11px] text-amber-900 flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Seniority filters apply to organizations above 300 employees; smaller companies ingest full teams up to your cap.
              </span>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingIngestion}
              className="px-5 py-2.5 rounded-xl btn-amber-primary font-semibold cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
            >
              {savingIngestion ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />}
              Save Ingestion Settings
            </button>
          </div>
        </form>
      )}

      {/* ── TAB 6: Platform & Daily Radar Scheduler ──────────────────────────── */}
      {activeTab === 'platform' && isSuperAdmin && (
        <div className="space-y-5 text-xs">
          {autoWorkerEnabled === false && (
            <div className="rounded-2xl bg-rose-50 border border-rose-200 p-4 flex items-start gap-3 text-rose-900">
              <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">Background Auto-Radar Worker is Disabled (`AUTO_RADAR_WORKER_ENABLED=false`)</div>
                <p className="text-[11px] text-rose-800 mt-0.5">
                  Scheduled intervals are saved in the database, but the worker process will skip automatic sweeps until `AUTO_RADAR_WORKER_ENABLED=true` is enabled in `.env`. Manual sweeps still run immediately.
                </p>
              </div>
            </div>
          )}

          {/* Automated Daily Radar Scheduler */}
          <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-5">
            <div className="border-b border-amber-100 pb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-xl bg-amber-50 text-amber-600 border border-amber-100 mt-0.5">
                  <Zap className="w-4 h-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-sm font-bold text-slate-900">Automated Daily Radar Scheduler</h3>
                    {isRunningSweep ? (
                      <span className="px-2 py-0.5 rounded text-[10px] bg-amber-100 text-amber-900 border border-amber-300 font-bold flex items-center gap-1 animate-pulse">
                        <RefreshCw className="w-2.5 h-2.5 animate-spin" />
                        Sweeping Now…
                      </span>
                    ) : radarSchedule?.enabled ? (
                      <span className="px-2 py-0.5 rounded text-[10px] bg-emerald-50 text-emerald-700 border border-emerald-200 font-semibold flex items-center gap-1">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                        Active ({radarSchedule.intervalHours}h Interval)
                      </span>
                    ) : (
                      <span className="px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600 border border-slate-200 font-medium">
                        Paused
                      </span>
                    )}
                  </div>
                  <p className="text-slate-500 mt-0.5">
                    Autonomously sweeps active pool companies for fresh &lt;24h jobs, hydrates specs, and runs AI classifications.
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2.5 shrink-0 flex-wrap">
                {isRunningSweep && (
                  <button
                    type="button"
                    disabled={recoveringLock}
                    onClick={handleRecoverLock}
                    className="px-3 py-1.5 rounded-xl bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-200 font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    {recoveringLock ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCcw className="w-3.5 h-3.5" />}
                    Recover Stuck Lock
                  </button>
                )}

                <button
                  type="button"
                  disabled={triggeringRadar || isRunningSweep}
                  onClick={handleTriggerRadarNow}
                  className="px-3.5 py-1.5 rounded-xl btn-amber-primary flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                >
                  <Play className={`w-3.5 h-3.5 ${triggeringRadar || isRunningSweep ? 'animate-spin' : ''}`} />
                  {triggeringRadar || isRunningSweep ? 'Sweeping…' : 'Run Sweep Now'}
                </button>

                <label className="relative inline-flex items-center cursor-pointer">
                  <input
                    type="checkbox"
                    checked={Boolean(radarSchedule?.enabled)}
                    disabled={savingSchedule}
                    onChange={(e) => handleToggleRadarEnabled(e.target.checked)}
                    className="sr-only peer"
                  />
                  <div className="w-11 h-6 bg-slate-200 rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-amber-600" />
                </label>
              </div>
            </div>

            {/* Interval Presets */}
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-800 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-amber-600" />
                  Recurring Execution Frequency
                </span>
                <span className="font-mono text-[11px] text-slate-500">
                  Current: Every <strong>{radarSchedule?.intervalHours || 24} hours</strong>
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2">
                {[2, 4, 6, 12, 24, 48].map((hours) => {
                  const isSelected = radarSchedule?.intervalHours === hours;
                  const label = hours === 24 ? '24h (Daily)' : hours === 48 ? '48h (2 Days)' : `${hours} Hours`;
                  return (
                    <button
                      key={hours}
                      type="button"
                      disabled={savingSchedule}
                      onClick={() => handleSetRadarInterval(hours)}
                      className={`px-3 py-2 rounded-xl font-semibold border text-center cursor-pointer transition-all ${
                        isSelected
                          ? 'bg-amber-600 text-white border-amber-600 shadow-xs'
                          : 'bg-[#F8FAFC] text-slate-700 border-amber-200/80 hover:bg-amber-50'
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}

                <div className="flex items-center gap-1">
                  <input
                    type="number"
                    min={1}
                    max={168}
                    value={customHoursInput}
                    onChange={(e) => setCustomHoursInput(e.target.value)}
                    className="w-14 px-2 py-2 font-mono text-center rounded-xl border border-amber-200/80 bg-[#F8FAFC] focus:bg-white focus:outline-none"
                    placeholder="Hrs"
                  />
                  <button
                    type="button"
                    disabled={savingSchedule || !customHoursInput}
                    onClick={() => handleSetRadarInterval(parseInt(customHoursInput, 10) || 24)}
                    className="px-2.5 py-2 rounded-xl font-semibold bg-white border border-amber-200/80 text-slate-700 hover:bg-slate-50 cursor-pointer"
                  >
                    Set
                  </button>
                </div>
              </div>
            </div>

            {/* Live Schedule Summary */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="p-3.5 rounded-xl bg-slate-50 border border-amber-200/80 space-y-1">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Next Scheduled Sweep</span>
                <div className="font-mono font-bold text-slate-900">{nextRunText}</div>
              </div>
              <div className="p-3.5 rounded-xl bg-slate-50 border border-amber-200/80 space-y-1">
                <span className="text-[10px] font-bold text-slate-400 uppercase tracking-wider">Last Run Executed</span>
                <div className="font-mono font-bold text-slate-900">
                  {radarSchedule?.lastRunAt
                    ? new Date(radarSchedule.lastRunAt).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit'
                      })
                    : 'Never executed'}
                </div>
              </div>
              <div className="p-3.5 rounded-xl bg-amber-50/50 border border-amber-200/80 space-y-1">
                <span className="text-[10px] font-bold text-amber-900/60 uppercase tracking-wider">Last Run Result</span>
                <div className="font-mono font-bold text-amber-950">
                  {radarSchedule?.lastResult
                    ? `⚡ ${radarSchedule.lastResult.newJobsFound ?? 0} new jobs (${
                        radarSchedule.lastResult.scannedCompanies ?? radarSchedule.lastResult.totalCompanies ?? 0
                      } accounts in ${
                        radarSchedule.lastResult.durationSec ??
                        Math.round((radarSchedule.lastResult.durationMs || 0) / 1000)
                      }s)`
                    : 'No recorded runs yet'}
                </div>
              </div>
            </div>

            {/* Recent Sweeps History Table */}
            {radarRuns.length > 0 && (
              <div className="space-y-2 pt-2 border-t border-amber-100">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-slate-700">Recent Automated Sweeps (Server History)</span>
                  <button
                    type="button"
                    onClick={handleRecoverLock}
                    disabled={recoveringLock}
                    className="text-[11px] font-semibold text-slate-500 hover:text-amber-700 cursor-pointer"
                  >
                    Force Reset Stuck Lock
                  </button>
                </div>
                <div className="overflow-x-auto rounded-xl border border-amber-200/80">
                  <table className="w-full text-left text-[11px] font-mono">
                    <thead className="bg-slate-50 border-b border-amber-200/80 text-slate-500 font-semibold">
                      <tr>
                        <th className="px-3 py-2">Started</th>
                        <th className="px-3 py-2">Trigger</th>
                        <th className="px-3 py-2">Companies</th>
                        <th className="px-3 py-2">New Jobs</th>
                        <th className="px-3 py-2">Errors</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-amber-100/60 bg-white">
                      {radarRuns.slice(0, 8).map((run) => (
                        <tr key={run.id} className="hover:bg-slate-50/60">
                          <td className="px-3 py-2 text-slate-700">
                            {new Date(run.started_at).toLocaleString([], {
                              month: 'short',
                              day: 'numeric',
                              hour: '2-digit',
                              minute: '2-digit'
                            })}
                          </td>
                          <td className="px-3 py-2 text-slate-600">{run.trigger_source}</td>
                          <td className="px-3 py-2 text-slate-800">{run.total_companies}</td>
                          <td className="px-3 py-2 font-bold text-amber-800">+{run.new_jobs_found}</td>
                          <td className="px-3 py-2 text-slate-500">{run.errors_count}</td>
                          <td className="px-3 py-2">
                            <span
                              className={`font-bold ${
                                run.status === 'completed'
                                  ? 'text-emerald-700'
                                  : run.status === 'running'
                                  ? 'text-amber-700'
                                  : 'text-rose-700'
                              }`}
                            >
                              {run.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>

          {/* Infrastructure & API Health Diagnostics */}
          <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Activity className="w-4 h-4 text-amber-600" />
                Infrastructure &amp; Provider Health Checks
              </h3>
              <p className="text-slate-500 mt-0.5">
                Server-configured keys and live endpoint reachability checks.
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {['openai', 'leadocean', 'reoon', 'dataimpulse'].map((k) => {
                const info = portalStatus[k];
                const test = portalTestResults[k];
                return (
                  <div key={k} className="p-3.5 rounded-xl border border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-bold uppercase text-slate-800">{k}</span>
                      {info?.configured ? (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold">
                          Configured
                        </span>
                      ) : (
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-200 text-slate-500">Missing</span>
                      )}
                    </div>
                    <div className="text-[11px] font-mono text-slate-600 truncate">
                      {info?.configured ? info.displayMask : 'Not set in .env'}
                    </div>
                    {test && (
                      <div className={`text-[11px] font-medium ${test.ok ? 'text-emerald-700' : 'text-rose-700'}`}>
                        {test.ok ? `✓ ${test.latencyMs}ms — ${test.message}` : `✗ ${test.message}`}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="button"
                disabled={testingPortal === 'openai'}
                onClick={() => handleTestPortal('openai', 'gpt-6-luna')}
                className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-amber-50 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5 text-amber-600" />
                {testingPortal === 'openai' ? 'Testing OpenAI…' : 'Test OpenAI (gpt-6-luna)'}
              </button>
              <button
                type="button"
                disabled={testingPortal === 'leadocean'}
                onClick={() => handleTestPortal('leadocean')}
                className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-amber-50 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Zap className="w-3.5 h-3.5 text-amber-600" />
                {testingPortal === 'leadocean' ? 'Testing LeadOcean…' : 'Test LeadOcean'}
              </button>
              <button
                type="button"
                disabled={testingPortal === 'reoon'}
                onClick={() => handleTestPortal('reoon')}
                className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-amber-50 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <CheckCircle2 className="w-3.5 h-3.5 text-amber-600" />
                {testingPortal === 'reoon' ? 'Testing Reoon…' : 'Test Reoon'}
              </button>
              <button
                type="button"
                disabled={testingProxy}
                onClick={handleTestProxy}
                className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-amber-50 font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${testingProxy ? 'animate-spin' : ''}`} />
                Test DataImpulse Proxy
              </button>
              {proxyTestIp && <span className="font-mono text-emerald-700 text-[11px]">{proxyTestIp}</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
