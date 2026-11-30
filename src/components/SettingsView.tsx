import React, { useEffect, useState } from 'react';
import {
  Building2,
  CheckCircle2,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  RefreshCw,
  Server,
  Settings,
  ShieldCheck,
  Sparkles,
  Trash2,
  UserPlus,
  Users
} from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase';
import { apiJson } from '@/services/apiClient';
import {
  createClientWorkspace,
  deleteClientWorkspace,
  fetchClientsWithStats,
  fetchDailyRadarSchedule,
  triggerDailyRadarNow,
  updateDailyRadarSchedule
} from '@/services/dataService';
import { fetchServerPortalsStatus } from '@/services/aiService';
import { copyToClipboard } from '@/lib/clipboard';
import type { AuthUser, Client } from '@shared/types';

export type SettingsTab = 'general' | 'agencies' | 'team' | 'ai' | 'platform';

interface SettingsViewProps {
  initialTab?: SettingsTab;
  selectedClientId: string | null;
  clients: Client[];
  currentUser: AuthUser | null;
  onRefreshClients: () => void;
  onSelectClient: (clientId: string | null) => void;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  initialTab = 'general',
  selectedClientId,
  clients,
  currentUser,
  onRefreshClients,
  onSelectClient
}) => {
  const [activeTab, setActiveTab] = useState<SettingsTab>(initialTab);
  const isSuperAdmin = currentUser?.role === 'super_admin';
  const isAgencyAdmin = currentUser?.role === 'agency_admin';
  const canManageTeam = isSuperAdmin || isAgencyAdmin;

  useEffect(() => {
    setActiveTab(initialTab);
  }, [initialTab]);

  // Agencies state
  const [agencies, setAgencies] = useState<Array<Client & { tamCount: number; usersCount: number }>>([]);
  const [newAgencyName, setNewAgencyName] = useState('');
  const [creatingAgency, setCreatingAgency] = useState(false);

  // Team state
  const [teamMembers, setTeamMembers] = useState<any[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteName, setInviteName] = useState('');
  const [inviteRole, setInviteRole] = useState<'agency_admin' | 'recruiter'>('recruiter');
  const [inviteClientId, setInviteClientId] = useState<string>(selectedClientId || clients[0]?.id || '');
  const [invitePassword, setInvitePassword] = useState('');
  const [lastInviteLink, setLastInviteLink] = useState('');
  const [inviting, setInviting] = useState(false);

  // Platform & Scheduler state
  const [portalStatus, setPortalStatus] = useState<Record<string, { configured: boolean; displayMask: string }>>({});
  const [radarSchedule, setRadarSchedule] = useState<any>(null);
  const [proxyTestIp, setProxyTestIp] = useState('');
  const [testingProxy, setTestingProxy] = useState(false);

  useEffect(() => {
    if (selectedClientId) setInviteClientId(selectedClientId);
  }, [selectedClientId]);

  const loadAgencies = () => {
    if (!isSuperAdmin) return;
    fetchClientsWithStats().then(setAgencies).catch(() => {});
  };

  const loadTeam = () => {
    if (!canManageTeam) return;
    let q = supabase.from('client_users').select('*, clients(name)').order('created_at', { ascending: false });
    if (!isSuperAdmin && currentUser?.clientId) q = q.eq('client_id', currentUser.clientId);
    else if (selectedClientId) q = q.eq('client_id', selectedClientId);
    q.then(({ data }) => setTeamMembers(data || []));
  };

  useEffect(() => {
    if (activeTab === 'agencies') loadAgencies();
    if (activeTab === 'team') loadTeam();
    if (activeTab === 'platform' && isSuperAdmin) {
      fetchServerPortalsStatus().then(setPortalStatus).catch(() => {});
      fetchDailyRadarSchedule().then(setRadarSchedule).catch(() => {});
    }
    if (activeTab === 'ai') {
      fetchServerPortalsStatus().then(setPortalStatus).catch(() => {});
    }
  }, [activeTab, selectedClientId]);

  const handleCreateAgency = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newAgencyName.trim()) return;
    setCreatingAgency(true);
    try {
      await createClientWorkspace(newAgencyName.trim());
      setNewAgencyName('');
      toast.success('Agency workspace created');
      loadAgencies();
      onRefreshClients();
    } catch (err: any) {
      toast.error(err?.message || 'Failed to create agency');
    } finally {
      setCreatingAgency(false);
    }
  };

  const handleInviteMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!inviteClientId) {
      toast.error('Select a client workspace');
      return;
    }
    setInviting(true);
    setLastInviteLink('');
    try {
      const res = await apiJson<{ inviteUrl?: string }>('/api/team/invite', {
        method: 'POST',
        body: JSON.stringify({
          clientId: inviteClientId,
          email: inviteEmail,
          fullName: inviteName,
          role: inviteRole,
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
    { id: 'agencies', label: 'Client Workspaces', icon: <Building2 className="w-3.5 h-3.5" />, hidden: !isSuperAdmin },
    { id: 'team', label: 'Team & Invites', icon: <Users className="w-3.5 h-3.5" />, hidden: !canManageTeam },
    { id: 'ai', label: 'AI Portals', icon: <Sparkles className="w-3.5 h-3.5" /> },
    { id: 'platform', label: 'Platform & Radar', icon: <Server className="w-3.5 h-3.5" />, hidden: !isSuperAdmin }
  ];

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="bg-white rounded-2xl border border-amber-200/80 p-2 flex flex-wrap gap-1.5">
        {tabs
          .filter((t) => !t.hidden)
          .map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                activeTab === t.id
                  ? 'btn-amber-primary'
                  : 'text-slate-600 hover:bg-amber-50'
              }`}
            >
              {t.icon}
              {t.label}
            </button>
          ))}
      </div>

      {/* Tab 1: General Profile */}
      {activeTab === 'general' && (
        <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4 text-xs max-w-2xl">
          <h3 className="text-sm font-bold text-slate-900">Your Account</h3>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <div className="text-slate-500">Full Name</div>
              <div className="font-semibold text-slate-900 mt-0.5">{currentUser?.fullName}</div>
            </div>
            <div>
              <div className="text-slate-500">Email</div>
              <div className="font-semibold text-slate-900 mt-0.5">{currentUser?.email}</div>
            </div>
            <div>
              <div className="text-slate-500">Role</div>
              <div className="font-semibold uppercase text-amber-800 mt-0.5">{currentUser?.role}</div>
            </div>
            <div>
              <div className="text-slate-500">Workspace</div>
              <div className="font-semibold text-slate-900 mt-0.5">
                {currentUser?.clientName || 'Master Platform'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Tab 2: Agencies */}
      {activeTab === 'agencies' && isSuperAdmin && (
        <div className="space-y-4">
          <form
            onSubmit={handleCreateAgency}
            className="bg-white rounded-2xl border border-amber-200/80 p-5 flex flex-wrap gap-3 items-end text-xs"
          >
            <div className="flex-1 min-w-[240px]">
              <label className="block font-semibold text-slate-700 mb-1">New Agency Client Name</label>
              <input
                type="text"
                required
                value={newAgencyName}
                onChange={(e) => setNewAgencyName(e.target.value)}
                placeholder="e.g. Apex Search Partners"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 focus:outline-none focus:border-amber-500"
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

          <div className="bg-white rounded-2xl border border-amber-200/80 divide-y divide-slate-100 text-xs">
            {agencies.map((a) => (
              <div key={a.id} className="p-4 flex items-center justify-between gap-3">
                <div>
                  <div className="font-bold text-slate-900">{a.name}</div>
                  <div className="text-[11px] text-slate-500">
                    {a.tamCount.toLocaleString()} TAM companies · {a.usersCount} users · slug: {a.slug}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => onSelectClient(a.id)}
                    className="px-3 py-1.5 rounded-lg btn-amber-soft cursor-pointer"
                  >
                    Switch Scope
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
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 3: Team & Invites */}
      {activeTab === 'team' && canManageTeam && (
        <div className="space-y-4 text-xs">
          {isSuperAdmin && (
            <form
              onSubmit={handleInviteMember}
              className="bg-white rounded-2xl border border-amber-200/80 p-5 space-y-3"
            >
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                <UserPlus className="w-4 h-4 text-amber-600" />
                Provision Client / Team Login (Invite-Only)
              </h3>
              <div className="grid grid-cols-1 md:grid-cols-5 gap-2.5">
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
                  <option value="agency_admin">Agency Admin</option>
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
          )}

          <div className="bg-white rounded-2xl border border-amber-200/80 divide-y divide-slate-100">
            {teamMembers.map((m) => (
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
                {isSuperAdmin && m.role !== 'super_admin' && (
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
                        await apiJson(`/api/team/member/${m.id}`, { method: 'DELETE' });
                        loadTeam();
                        toast.success('Member removed');
                      }}
                      className="p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-red-600 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Tab 4: AI Portals */}
      {activeTab === 'ai' && (
        <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4 text-xs">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-5 h-5 text-emerald-600" />
            <div>
              <h3 className="text-sm font-bold text-slate-900">Server-Managed AI Portals</h3>
              <p className="text-slate-500">
                All API keys live strictly on the server (.env) and are never sent to the browser.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {['openai', 'deepseek', 'openrouter', 'bitdeer', 'deepinfra'].map((p) => {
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

      {/* Tab 5: Platform & Daily Radar */}
      {activeTab === 'platform' && isSuperAdmin && (
        <div className="space-y-4 text-xs">
          <div className="bg-white rounded-2xl border border-amber-200/80 p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Autonomous Daily Radar Schedule</h3>
                <p className="text-slate-500">
                  Controls the 24/7 worker schedule (only runs automatically when worker AUTO_RADAR_WORKER_ENABLED=true)
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={async () => {
                    const next = await updateDailyRadarSchedule({ enabled: !radarSchedule?.enabled });
                    setRadarSchedule(next);
                    toast.success(`Auto-schedule ${next.enabled ? 'enabled' : 'paused'}`);
                  }}
                  className="px-3 py-1.5 rounded-xl btn-amber-soft cursor-pointer"
                >
                  {radarSchedule?.enabled ? 'Disable Auto-Schedule' : 'Enable Auto-Schedule'}
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    await triggerDailyRadarNow({ concurrency: 15 });
                    toast.success('Manual Radar sweep triggered');
                  }}
                  className="px-3 py-1.5 rounded-xl btn-amber-primary cursor-pointer"
                >
                  Run Sweep Now
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
              {['leadocean', 'reoon', 'dataimpulse'].map((k) => {
                const info = portalStatus[k];
                return (
                  <div key={k} className="p-3 rounded-xl border border-slate-200 bg-slate-50/70">
                    <div className="font-bold uppercase text-slate-700">{k}</div>
                    <div className="text-[11px] font-mono text-slate-600 mt-1">
                      {info?.configured ? info.displayMask : 'Not configured'}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex items-center gap-3 pt-2">
              <button
                type="button"
                disabled={testingProxy}
                onClick={handleTestProxy}
                className="px-3 py-1.5 rounded-xl border border-slate-200 hover:bg-amber-50 flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${testingProxy ? 'animate-spin' : ''}`} />
                Test DataImpulse Residential Proxy
              </button>
              {proxyTestIp && <span className="font-mono text-emerald-700">{proxyTestIp}</span>}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
