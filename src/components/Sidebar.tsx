import React, { useEffect, useState } from 'react';
import {
  Activity,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  Coins,
  FolderDown,
  Globe,
  Layers,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  UploadCloud,
  Users
} from 'lucide-react';
import type { AuthUser, Client } from '@shared/types';
import { apiJson } from '@/services/apiClient';

export type ActiveTab =
  | 'dashboard'
  | 'jobs'
  | 'top_hiring'
  | 'companies'
  | 'people'
  | 'downloads'
  | 'ledger'
  | 'settings';

interface SidebarProps {
  activeTab: ActiveTab;
  onSelectTab: (tab: ActiveTab) => void;
  clients: Client[];
  selectedClientId: string | null;
  onSelectClient: (clientId: string | null) => void;
  onOpenUpload: () => void;
  onOpenBatchRadar: () => void;
  onOpenEnrichment: () => void;
  onOpenManageAgencies?: () => void;
  onOpenHome?: () => void;
  freshJobsToday?: number;
  pendingExportsCount?: number;
  pendingQueueCount?: number;
  viewMode: 'admin' | 'client';
  currentUser?: AuthUser | null;
  onLogout?: () => void;
  isCollapsed?: boolean;
}

const BlinkingEyeIcon: React.FC = () => (
  <svg
    className="w-5 h-5 relative z-10 shrink-0 animate-eye-blink overflow-visible"
    viewBox="0 0 24 24"
    fill="none"
    xmlns="http://www.w3.org/2000/svg"
  >
    <path
      d="M2 12C4.5 6.5 8 4 12 4C16 4 19.5 6.5 22 12C19.5 17.5 16 20 12 20C8 20 4.5 17.5 2 12Z"
      fill="#FEF3C7"
      stroke="#D97706"
      strokeWidth="1.8"
      strokeLinejoin="round"
    />
    <circle cx="12" cy="12" r="5" fill="#F97316" fillOpacity="0.25" />
    <circle cx="12" cy="12" r="3.5" fill="#EA580C" stroke="#C2410C" strokeWidth="0.8" />
    <ellipse cx="12" cy="12" rx="1.1" ry="2.8" fill="#1C1917" />
    <circle cx="10.8" cy="10.5" r="0.75" fill="#FFFFFF" opacity="0.9" />
  </svg>
);

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  clients,
  selectedClientId,
  onSelectClient,
  onOpenUpload,
  onOpenBatchRadar,
  onOpenEnrichment,
  onOpenManageAgencies,
  onOpenHome,
  pendingExportsCount = 0,
  pendingQueueCount = 0,
  viewMode,
  currentUser,
  onLogout,
  isCollapsed = false
}) => {
  const [clientDropdownOpen, setClientDropdownOpen] = useState(false);
  const [radarBadge, setRadarBadge] = useState('4h Auto');
  const currentClient = clients.find((c) => c.id === selectedClientId);
  const isSuperAdmin = currentUser?.role === 'super_admin';

  useEffect(() => {
    if (!isSuperAdmin || viewMode !== 'admin') return;
    let cancelled = false;
    apiJson<{ enabled?: boolean; intervalHours?: number }>('/api/daily-radar/schedule')
      .then((s) => {
        if (cancelled) return;
        if (s?.enabled === false) setRadarBadge('Paused');
        else if (s?.intervalHours) setRadarBadge(`${s.intervalHours}h Auto`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isSuperAdmin, viewMode]);

  const handleManageAgenciesClick = () => {
    setClientDropdownOpen(false);
    if (onOpenManageAgencies) {
      onOpenManageAgencies();
    } else {
      onSelectTab('settings');
    }
  };

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    renderIcon: (cls: string) => React.ReactNode;
    badge?: number;
    badgePulse?: boolean;
    hidden?: boolean;
  }> = [
    {
      id: 'dashboard',
      label: 'Overview',
      renderIcon: (cls) => <LayoutDashboard className={cls} />
    },
    {
      id: 'jobs',
      label: 'Job Board',
      renderIcon: (cls) => <Briefcase className={cls} />
    },
    {
      id: 'top_hiring',
      label: 'Top Hiring Accounts',
      renderIcon: (cls) => <TrendingUp className={cls} />,
      hidden: !(viewMode === 'client' || Boolean(selectedClientId))
    },
    {
      id: 'companies',
      label: 'Companies',
      renderIcon: (cls) => <Building2 className={cls} />
    },
    {
      id: 'people',
      label: 'Decision Makers',
      renderIcon: (cls) => <Users className={cls} />,
      hidden: !isSuperAdmin || viewMode !== 'admin'
    },
    {
      id: 'downloads',
      label: 'Downloads',
      renderIcon: (cls) => <FolderDown className={cls} />,
      badge: pendingExportsCount > 0 ? pendingExportsCount : undefined,
      badgePulse: pendingExportsCount > 0
    },
    {
      id: 'ledger',
      label: 'Credit Ledger',
      renderIcon: (cls) => <Coins className={cls} />,
      hidden: !isSuperAdmin || viewMode !== 'admin'
    },
    {
      id: 'settings',
      label: 'Settings',
      renderIcon: (cls) => <Settings className={cls} />
    }
  ];

  const roleLabel =
    currentUser?.role === 'super_admin'
      ? 'Master'
      : currentUser?.role === 'agency_admin'
      ? 'Admin'
      : currentUser?.role === 'hiring_manager'
      ? 'Manager'
      : 'Recruiter';

  return (
    <aside
      className={`${
        isCollapsed ? 'w-16' : 'w-[244px]'
      } bg-white border-r border-amber-200/80 flex flex-col h-screen sticky top-0 select-none z-30 shrink-0 transition-all duration-300`}
    >
      {/* Brand Header */}
      {isCollapsed ? (
        <div className="p-3 border-b border-amber-200/80 flex flex-col items-center justify-center">
          <div className="relative flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200/80 shadow-2xs">
            <span className="animate-ping absolute inline-flex h-3.5 w-3.5 rounded-full bg-amber-400 opacity-35" />
            <BlinkingEyeIcon />
          </div>
        </div>
      ) : (
        <div className="p-3.5 pb-3 border-b border-amber-200/80">
          <div className="flex items-center justify-between gap-1.5">
            <div className="flex-1 min-w-0 flex items-center">
              <picture className="w-full">
                <source srcSet="/logo.webp" type="image/webp" />
                <img
                  src="/logo.png"
                  alt="Souron Eye"
                  className="w-full h-auto max-h-[64px] object-contain object-left drop-shadow-sm transition-transform hover:scale-[1.01]"
                />
              </picture>
            </div>
            <span className="text-[9.5px] font-bold tracking-wider uppercase px-2 py-0.5 rounded-lg bg-amber-100/80 text-amber-900 border border-amber-300/80 shadow-2xs shrink-0">
              {viewMode === 'client' ? 'Client' : 'Master'}
            </span>
          </div>

          {/* Eye is watching Status Badge */}
          <div className="mt-2.5 flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl bg-gradient-to-r from-amber-50/95 via-orange-50/70 to-amber-50/90 border border-amber-200/80 shadow-[0_1px_2px_rgba(217,119,6,0.06)]">
            <div className="flex items-center space-x-2 min-w-0">
              <div className="relative flex items-center justify-center w-5 h-5 shrink-0">
                <span className="animate-ping absolute inline-flex h-3.5 w-3.5 rounded-full bg-amber-400 opacity-35" />
                <BlinkingEyeIcon />
              </div>
              <span className="font-semibold text-[11.5px] text-amber-950 tracking-tight whitespace-nowrap">Eye is watching</span>
            </div>
            <span className="text-[9.5px] font-mono font-bold text-amber-700 bg-amber-100/90 px-1.5 py-0.5 rounded border border-amber-300/60 shrink-0 whitespace-nowrap">
              24/7 LIVE
            </span>
          </div>
        </div>
      )}

      {/* Scope Selector: Admin Switcher vs Client Locked Badge */}
      {isCollapsed ? (
        <div className="p-2 border-b border-amber-200/80 flex justify-center relative">
          <button
            type="button"
            onClick={() => isSuperAdmin && viewMode === 'admin' && setClientDropdownOpen(!clientDropdownOpen)}
            className={`w-10 h-10 rounded-xl bg-[#F8FAFC] border border-amber-200/80 hover:bg-amber-50/80 flex items-center justify-center text-slate-600 transition-colors relative group ${
              isSuperAdmin && viewMode === 'admin' ? 'cursor-pointer' : 'cursor-default'
            }`}
            title={
              selectedClientId
                ? currentClient?.name
                : viewMode === 'admin'
                ? 'Master Database'
                : currentClient?.name || 'Dedicated Workspace'
            }
            aria-label="Workspace Scope"
          >
            {selectedClientId || viewMode === 'client' ? (
              <ShieldCheck className="w-5 h-5 text-amber-600" />
            ) : (
              <Layers className="w-5 h-5 text-[#64748B]" />
            )}
            <div className="absolute left-full ml-2.5 px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
              {selectedClientId
                ? currentClient?.name
                : viewMode === 'admin'
                ? 'Master Database'
                : currentClient?.name || 'Dedicated Workspace'}
            </div>
          </button>

          {isSuperAdmin && viewMode === 'admin' && clientDropdownOpen && (
            <div className="absolute left-full top-0 ml-2 bg-white border border-amber-200/80 rounded-xl shadow-xl py-1 z-50 text-xs w-60 max-h-80 overflow-y-auto">
              <button
                type="button"
                onClick={() => {
                  onSelectClient(null);
                  setClientDropdownOpen(false);
                }}
                className="w-full px-3.5 py-2.5 text-left flex items-center justify-between hover:bg-[#F8FAFC] text-[#1E293B] cursor-pointer"
              >
                <div className="flex items-center space-x-2.5 truncate">
                  <Layers className="w-4 h-4 text-[#64748B]" />
                  <div>
                    <div className="font-semibold text-[#1E293B]">Master Database</div>
                    <div className="text-[11px] text-[#64748B]">All monitored accounts</div>
                  </div>
                </div>
                {!selectedClientId && <Check className="w-4 h-4 text-amber-600" />}
              </button>

              <div className="border-t border-amber-200/80 my-1 px-3.5 py-1 text-[10px] uppercase tracking-wider text-[#94A3B8] font-bold">
                Client Portals
              </div>

              {clients.map((client) => (
                <button
                  key={client.id}
                  type="button"
                  onClick={() => {
                    onSelectClient(client.id);
                    setClientDropdownOpen(false);
                  }}
                  className="w-full px-3.5 py-2.5 text-left flex items-center justify-between hover:bg-[#F8FAFC] text-[#1E293B] cursor-pointer"
                >
                  <div className="flex items-center space-x-2.5 truncate">
                    <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
                    <div className="truncate">
                      <div className="font-semibold text-[#1E293B] truncate">{client.name}</div>
                      <div className="text-[11px] text-[#64748B]">Target ICP Watchlist</div>
                    </div>
                  </div>
                  {selectedClientId === client.id && <Check className="w-4 h-4 text-amber-600 shrink-0" />}
                </button>
              ))}

              <div className="border-t border-amber-200/80 mt-1 pt-1 px-1">
                <button
                  type="button"
                  onClick={handleManageAgenciesClick}
                  className="w-full px-2.5 py-1.5 text-left flex items-center space-x-2 rounded-lg hover:bg-amber-50 text-[#D97706] font-semibold text-xs cursor-pointer transition-colors"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Manage / Add Agency</span>
                </button>
              </div>
            </div>
          )}
        </div>
      ) : (
        <div className="p-3.5 border-b border-amber-200/80">
          <div className="text-[11px] uppercase tracking-wider text-[#94A3B8] px-2 mb-2 font-bold flex items-center justify-between">
            <span>{viewMode === 'client' ? 'Account' : 'Scope'}</span>
            {viewMode === 'client' && <Lock className="w-3.5 h-3.5 text-[#94A3B8]" />}
          </div>

          {isSuperAdmin && viewMode === 'admin' ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setClientDropdownOpen(!clientDropdownOpen)}
                className="w-full flex items-center justify-between px-3.5 py-2.5 text-xs font-semibold rounded-xl bg-[#F8FAFC] hover:bg-slate-100 border border-amber-200/80 text-[#1E293B] transition-colors focus:outline-none focus:ring-1 focus:ring-amber-500 cursor-pointer"
              >
                <div className="flex items-center space-x-2.5 truncate">
                  {selectedClientId ? (
                    <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
                  ) : (
                    <Layers className="w-4 h-4 text-[#64748B] shrink-0" />
                  )}
                  <span className="truncate text-left">
                    {selectedClientId ? currentClient?.name : 'Master Database'}
                  </span>
                </div>
                <ChevronDown
                  className={`w-4 h-4 text-[#64748B] transition-transform shrink-0 ${
                    clientDropdownOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {clientDropdownOpen && (
                <div className="absolute left-0 right-0 mt-1.5 bg-white border border-amber-200/80 rounded-xl shadow-lg py-1 z-50 text-xs overflow-hidden max-h-80 overflow-y-auto">
                  <button
                    type="button"
                    onClick={() => {
                      onSelectClient(null);
                      setClientDropdownOpen(false);
                    }}
                    className="w-full px-3.5 py-2.5 text-left flex items-center justify-between hover:bg-[#F8FAFC] text-[#1E293B] cursor-pointer"
                  >
                    <div className="flex items-center space-x-2.5 truncate">
                      <Layers className="w-4 h-4 text-[#64748B]" />
                      <div>
                        <div className="font-semibold text-[#1E293B]">Master Database</div>
                        <div className="text-[11px] text-[#64748B]">All monitored accounts</div>
                      </div>
                    </div>
                    {!selectedClientId && <Check className="w-4 h-4 text-amber-600" />}
                  </button>

                  <div className="border-t border-amber-200/80 my-1 px-3.5 py-1 text-[10px] uppercase tracking-wider text-[#94A3B8] font-bold">
                    Client Portals
                  </div>

                  {clients.map((client) => (
                    <button
                      key={client.id}
                      type="button"
                      onClick={() => {
                        onSelectClient(client.id);
                        setClientDropdownOpen(false);
                      }}
                      className="w-full px-3.5 py-2.5 text-left flex items-center justify-between hover:bg-[#F8FAFC] text-[#1E293B] cursor-pointer"
                    >
                      <div className="flex items-center space-x-2.5 truncate">
                        <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
                        <div className="truncate">
                          <div className="font-semibold text-[#1E293B] truncate">{client.name}</div>
                          <div className="text-[11px] text-[#64748B]">Target ICP Watchlist</div>
                        </div>
                      </div>
                      {selectedClientId === client.id && <Check className="w-4 h-4 text-amber-600 shrink-0" />}
                    </button>
                  ))}

                  <div className="border-t border-amber-200/80 mt-1 pt-1 px-1">
                    <button
                      type="button"
                      onClick={handleManageAgenciesClick}
                      className="w-full px-2.5 py-1.5 text-left flex items-center space-x-2 rounded-lg hover:bg-amber-50 text-[#D97706] font-semibold text-xs cursor-pointer transition-colors"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Manage / Add Agency</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          ) : (
            <div className="flex items-center space-x-2.5 px-3.5 py-2.5 rounded-xl bg-[#F8FAFC] border border-amber-200/80 text-xs">
              <div className="w-6 h-6 rounded-lg bg-amber-50 flex items-center justify-center text-amber-600 shrink-0 border border-amber-200/50">
                <ShieldCheck className="w-4 h-4" />
              </div>
              <div className="truncate">
                <div className="font-semibold text-[#1E293B] truncate">{currentClient?.name || 'Client Account'}</div>
                <div className="text-[11px] text-[#64748B]">Dedicated Workspace</div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Navigation Links */}
      <nav className={`flex-1 ${isCollapsed ? 'p-2 space-y-2' : 'p-2.5 space-y-1'} overflow-y-auto`}>
        {!isCollapsed && (
          <div className="text-[10.5px] uppercase tracking-wider text-[#94A3B8] px-2 mb-1.5 font-bold">
            Platform
          </div>
        )}

        {navItems
          .filter((item) => !item.hidden)
          .map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                title={item.label}
                aria-label={item.label}
                className={
                  isCollapsed
                    ? `w-10 h-10 mx-auto flex items-center justify-center rounded-xl transition-all cursor-pointer relative group ${
                        active
                          ? 'bg-amber-100/90 text-amber-800 border border-amber-300/80 shadow-2xs'
                          : 'text-[#64748B] hover:text-[#1E293B] hover:bg-[#F8FAFC]'
                      }`
                    : `w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13.5px] font-medium transition-colors cursor-pointer ${
                        active
                          ? 'bg-amber-50/90 text-amber-800 font-semibold border border-amber-200/80 shadow-2xs'
                          : 'text-[#64748B] hover:text-[#1E293B] hover:bg-[#F8FAFC]'
                      }`
                }
              >
                {isCollapsed ? (
                  <>
                    <div className="relative flex items-center justify-center">
                      {item.renderIcon(`w-5 h-5 ${active ? 'text-amber-700' : 'text-[#64748B]'}`)}
                      {item.id === 'downloads' && pendingExportsCount > 0 && (
                        <span className="absolute -top-1 -right-1 w-2.5 h-2.5 bg-amber-500 rounded-full animate-ping" />
                      )}
                    </div>
                    <div className="absolute left-full ml-2.5 px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                      {item.label}
                      {item.badge !== undefined ? ` (${item.badge} in progress)` : ''}
                    </div>
                  </>
                ) : (
                  <div className="flex items-center justify-between w-full min-w-0">
                    <div className="flex items-center space-x-3 min-w-0">
                      {item.renderIcon(
                        `w-[18px] h-[18px] shrink-0 ${active ? 'text-amber-600' : 'text-[#64748B]'}`
                      )}
                      <span className="truncate">{item.label}</span>
                    </div>
                    {item.badge !== undefined && (
                      <span className="inline-flex items-center space-x-1 px-2 py-0.5 text-[10px] font-bold rounded-full bg-amber-100 text-amber-800 border border-amber-300 shrink-0">
                        {item.badgePulse && <Loader2 className="w-2.5 h-2.5 animate-spin text-amber-600" />}
                        <span>{item.badge}</span>
                      </span>
                    )}
                  </div>
                )}
              </button>
            );
          })}
      </nav>

      {/* Engine Controls: Only in Admin Console */}
      {isSuperAdmin && viewMode === 'admin' ? (
        isCollapsed ? (
          <div className="p-2 border-t border-amber-200/80 bg-[#F8FAFC] flex flex-col items-center space-y-2">
            <button
              type="button"
              onClick={onOpenBatchRadar}
              className="w-10 h-10 rounded-xl bg-white border border-amber-200/80 hover:bg-amber-50 flex items-center justify-center text-amber-600 transition-colors cursor-pointer shadow-2xs relative group"
              title="Daily Radar Sweep"
              aria-label="Daily Radar"
            >
              <Activity className="w-4 h-4" />
              <div className="absolute left-full ml-2.5 px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                Daily Radar
              </div>
            </button>

            <button
              type="button"
              onClick={onOpenEnrichment}
              className="w-10 h-10 rounded-xl bg-white border border-amber-200/80 hover:bg-amber-50 flex items-center justify-center text-amber-600 transition-colors cursor-pointer shadow-2xs relative group"
              title="Enrich Baseline (TAM Sync)"
              aria-label="Enrich Baseline"
            >
              {pendingQueueCount > 0 ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <Sparkles className="w-4 h-4" />
              )}
              <div className="absolute left-full ml-2.5 px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                Enrich Baseline {pendingQueueCount > 0 ? `(${pendingQueueCount})` : ''}
              </div>
            </button>

            <button
              type="button"
              onClick={onOpenUpload}
              className="w-10 h-10 rounded-xl bg-white border border-amber-200/80 hover:bg-slate-50 flex items-center justify-center text-[#64748B] transition-colors cursor-pointer shadow-2xs relative group"
              title="Upload TAM CSV"
              aria-label="Upload TAM CSV"
            >
              <UploadCloud className="w-4 h-4" />
              <div className="absolute left-full ml-2.5 px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                Upload TAM CSV
              </div>
            </button>
          </div>
        ) : (
          <div className="p-2.5 border-t border-amber-200/80 bg-[#F8FAFC]">
            <div className="text-[10.5px] uppercase tracking-wider text-[#94A3B8] px-1.5 mb-1.5 font-bold flex items-center justify-between">
              <span>System Tasks</span>
              <span className="text-[9.5px] text-amber-700 bg-amber-100/80 px-1.5 py-0.5 rounded border border-amber-200/60 font-semibold">
                Admin
              </span>
            </div>

            <div className="space-y-1.5">
              <button
                type="button"
                onClick={onOpenBatchRadar}
                className="w-full flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold bg-white hover:bg-amber-50/40 border border-amber-200/80 hover:border-amber-200 text-[#1E293B] transition-colors cursor-pointer shadow-2xs"
              >
                <div className="flex items-center space-x-2 min-w-0">
                  <Activity className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  <span className="truncate">Daily Radar</span>
                </div>
                <span className="text-[10.5px] text-[#64748B] font-mono shrink-0">{radarBadge}</span>
              </button>

              <button
                type="button"
                onClick={onOpenEnrichment}
                className="w-full flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold bg-white hover:bg-amber-50/40 border border-amber-200/80 hover:border-amber-200 text-[#1E293B] transition-colors cursor-pointer shadow-2xs"
              >
                <div className="flex items-center space-x-2 min-w-0">
                  {pendingQueueCount > 0 ? (
                    <Loader2 className="w-3.5 h-3.5 text-amber-600 animate-spin shrink-0" />
                  ) : (
                    <Sparkles className="w-3.5 h-3.5 text-amber-600 shrink-0" />
                  )}
                  <span className="truncate">Enrich Baseline</span>
                </div>
                <span className="text-[10.5px] text-[#64748B] font-mono shrink-0">
                  {pendingQueueCount > 0 ? `${pendingQueueCount} Q` : 'TAM Sync'}
                </span>
              </button>

              <button
                type="button"
                onClick={onOpenUpload}
                className="w-full flex items-center justify-between gap-1.5 px-2.5 py-2 rounded-xl text-xs font-semibold bg-white hover:bg-slate-50 border border-amber-200/80 text-[#1E293B] transition-colors cursor-pointer shadow-2xs"
              >
                <div className="flex items-center space-x-2 min-w-0">
                  <UploadCloud className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
                  <span className="truncate">Upload TAM CSV</span>
                </div>
                <span className="text-[10.5px] text-[#64748B] font-mono shrink-0">Import</span>
              </button>
            </div>
          </div>
        )
      ) : isCollapsed ? (
        <div className="p-2 border-t border-amber-200/80 bg-[#F8FAFC] flex justify-center">
          <div
            className="w-10 h-10 rounded-xl bg-amber-50/80 border border-amber-200/60 flex items-center justify-center text-amber-600 relative group cursor-default"
            title="Active Account Monitoring"
          >
            <ShieldCheck className="w-4 h-4" />
            <div className="absolute left-full ml-2.5 px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
              Active Account Monitoring
            </div>
          </div>
        </div>
      ) : (
        <div className="p-3.5 border-t border-amber-200/80 bg-[#F8FAFC]">
          <div className="flex items-center space-x-2.5 text-xs text-[#64748B] font-medium">
            <ShieldCheck className="w-4 h-4 text-amber-600 shrink-0" />
            <span className="truncate">Active Account Monitoring</span>
          </div>
        </div>
      )}

      {/* User Session Profile & Quick Switch */}
      {currentUser &&
        (isCollapsed ? (
          <div className="p-2 border-t border-amber-200/80 bg-white flex flex-col items-center space-y-2">
            <div
              className="w-8 h-8 rounded-full bg-gradient-to-tr from-amber-500 to-orange-400 flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-2xs border border-amber-300 relative group cursor-default"
              title={`${currentUser.fullName || 'User'} (${currentUser.role})`}
            >
              {currentUser.fullName ? currentUser.fullName.charAt(0).toUpperCase() : 'U'}
              <div className="absolute left-full ml-2.5 px-2.5 py-1 bg-slate-900 text-white text-xs font-semibold rounded-lg shadow-lg whitespace-nowrap opacity-0 group-hover:opacity-100 pointer-events-none transition-opacity z-50">
                <div className="font-bold">{currentUser.fullName}</div>
                <div className="text-[10px] text-slate-300 font-mono">{currentUser.email}</div>
              </div>
            </div>
            {onLogout && (
              <button
                type="button"
                onClick={onLogout}
                title="Switch Account / Sign Out"
                aria-label="Switch Account / Sign Out"
                className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>
        ) : (
          <div className="p-3 border-t border-amber-200/80 bg-white flex items-center justify-between gap-2">
            <div className="flex items-center space-x-2.5 min-w-0">
              <div className="w-8 h-8 rounded-full bg-gradient-to-tr from-amber-500 to-orange-400 flex items-center justify-center text-white font-bold text-xs shrink-0 shadow-2xs border border-amber-300">
                {currentUser.fullName ? currentUser.fullName.charAt(0).toUpperCase() : 'U'}
              </div>
              <div className="min-w-0 truncate">
                <div className="text-xs font-bold text-[#1E293B] truncate leading-tight flex items-center gap-1.5">
                  <span className="truncate">{currentUser.fullName || currentUser.email}</span>
                  <span className="text-[9px] font-mono font-semibold px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300/80 shrink-0">
                    {roleLabel}
                  </span>
                </div>
                <div className="text-[10px] text-[#64748B] truncate leading-tight font-mono mt-0.5">
                  {currentUser.email}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1 shrink-0">
              {onOpenHome ? (
                <button
                  type="button"
                  onClick={onOpenHome}
                  title="View Public Homepage"
                  aria-label="View Public Homepage"
                  className="p-1.5 text-slate-400 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                >
                  <Globe className="w-4 h-4" />
                </button>
              ) : (
                <a
                  href="/?view=home"
                  target="_blank"
                  rel="noopener noreferrer"
                  title="View Public Homepage"
                  aria-label="View Public Homepage"
                  className="p-1.5 text-slate-400 hover:text-amber-700 hover:bg-amber-50 rounded-lg transition-colors cursor-pointer"
                >
                  <Globe className="w-4 h-4" />
                </a>
              )}
              {onLogout && (
                <button
                  type="button"
                  onClick={onLogout}
                  title="Switch Account / Sign Out"
                  aria-label="Switch Account / Sign Out"
                  className="p-1.5 text-slate-400 hover:text-rose-600 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        ))}
    </aside>
  );
};
