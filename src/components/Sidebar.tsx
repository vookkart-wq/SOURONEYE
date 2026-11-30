import React, { useState } from 'react';
import {
  Activity,
  Briefcase,
  Building2,
  Check,
  ChevronDown,
  Coins,
  FolderDown,
  Globe,
  Kanban,
  LayoutDashboard,
  Loader2,
  Lock,
  LogOut,
  Settings,
  Sparkles,
  TrendingUp,
  UploadCloud,
  Users
} from 'lucide-react';
import type { AuthUser, Client } from '@shared/types';

export type ActiveTab =
  | 'dashboard'
  | 'jobs'
  | 'top_hiring'
  | 'companies'
  | 'people'
  | 'outreach'
  | 'pipeline'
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
  freshJobsToday?: number;
  pipelineCount?: number;
  pendingExportsCount?: number;
  pendingQueueCount?: number;
  viewMode: 'admin' | 'client';
  currentUser?: AuthUser | null;
  onLogout?: () => void;
  isCollapsed?: boolean;
}

export const Sidebar: React.FC<SidebarProps> = ({
  activeTab,
  onSelectTab,
  clients,
  selectedClientId,
  onSelectClient,
  onOpenUpload,
  onOpenBatchRadar,
  onOpenEnrichment,
  freshJobsToday = 0,
  pipelineCount = 0,
  pendingExportsCount = 0,
  pendingQueueCount = 0,
  viewMode,
  currentUser,
  onLogout,
  isCollapsed = false
}) => {
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const currentClient = clients.find((c) => c.id === selectedClientId);
  const isSuperAdmin = currentUser?.role === 'super_admin';

  const navItems: Array<{
    id: ActiveTab;
    label: string;
    icon: React.ReactNode;
    badge?: number;
    badgePulse?: boolean;
    hidden?: boolean;
  }> = [
    { id: 'dashboard', label: 'Overview', icon: <LayoutDashboard className="w-4 h-4 shrink-0" /> },
    {
      id: 'jobs',
      label: 'Job Board',
      icon: <Briefcase className="w-4 h-4 shrink-0" />,
      badge: freshJobsToday > 0 ? freshJobsToday : undefined
    },
    { id: 'top_hiring', label: 'Top Hiring', icon: <TrendingUp className="w-4 h-4 shrink-0" /> },
    { id: 'companies', label: 'Company Pool', icon: <Building2 className="w-4 h-4 shrink-0" /> },
    {
      id: 'people',
      label: 'Decision Makers',
      icon: <Users className="w-4 h-4 shrink-0" />,
      hidden: !isSuperAdmin
    },
    { id: 'outreach', label: 'Outreach Studio', icon: <Sparkles className="w-4 h-4 shrink-0" /> },
    {
      id: 'pipeline',
      label: 'Pipeline',
      icon: <Kanban className="w-4 h-4 shrink-0" />,
      badge: pipelineCount > 0 ? pipelineCount : undefined
    },
    {
      id: 'downloads',
      label: 'Downloads',
      icon: <FolderDown className="w-4 h-4 shrink-0" />,
      badge: pendingExportsCount > 0 ? pendingExportsCount : undefined,
      badgePulse: pendingExportsCount > 0
    },
    {
      id: 'ledger',
      label: 'Credit Ledger',
      icon: <Coins className="w-4 h-4 shrink-0" />,
      hidden: !isSuperAdmin
    },
    { id: 'settings', label: 'Settings', icon: <Settings className="w-4 h-4 shrink-0" /> }
  ];

  return (
    <aside
      className={`${
        isCollapsed ? 'w-16' : 'w-72'
      } bg-white border-r border-amber-200/80 flex flex-col h-screen sticky top-0 select-none z-30 shrink-0 transition-all duration-300`}
    >
      {/* Brand Header */}
      {isCollapsed ? (
        <div className="p-3 border-b border-amber-200/80 flex flex-col items-center justify-center">
          <div className="relative flex items-center justify-center w-9 h-9 rounded-xl bg-gradient-to-r from-amber-50 to-orange-50 border border-amber-200/80">
            <span className="animate-ping absolute inline-flex h-3.5 w-3.5 rounded-full bg-amber-400 opacity-35" />
            <img src="/eye.png" alt="Souron Eye" className="w-5 h-5 relative z-10 object-contain" />
          </div>
        </div>
      ) : (
        <div className="p-4 pb-3.5 border-b border-amber-200/80">
          <div className="flex items-center justify-between gap-2">
            <picture className="flex-1 min-w-0">
              <source srcSet="/logo.webp" type="image/webp" />
              <img src="/logo.png" alt="Souron Eye" className="w-full h-auto max-h-[68px] object-contain object-left" />
            </picture>
            <span className="text-[10px] font-bold tracking-wider uppercase px-2.5 py-1 rounded-lg bg-amber-100/80 text-amber-900 border border-amber-300/80 shrink-0">
              {viewMode === 'client' ? 'Client' : 'Master'}
            </span>
          </div>

          <div className="mt-3 flex items-center justify-between px-3.5 py-2 rounded-xl bg-gradient-to-r from-amber-50/95 via-orange-50/70 to-amber-50/90 border border-amber-200/80">
            <div className="flex items-center space-x-2">
              <span className="relative flex h-2.5 w-2.5">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-amber-500 opacity-75" />
                <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-amber-600" />
              </span>
              <span className="font-semibold text-xs text-amber-950">Eye is watching</span>
            </div>
            <span className="text-[10px] font-mono font-bold text-amber-700 bg-amber-100/90 px-1.5 py-0.5 rounded border border-amber-300/60">
              24/7 LIVE
            </span>
          </div>
        </div>
      )}

      {/* Workspace Scope Switcher */}
      {!isCollapsed && (
        <div className="p-3 border-b border-amber-200/80 relative">
          <button
            type="button"
            onClick={() => isSuperAdmin && setDropdownOpen(!dropdownOpen)}
            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-left text-xs transition-colors ${
              isSuperAdmin
                ? 'bg-slate-50 border-amber-200/80 hover:bg-amber-50/70 cursor-pointer'
                : 'bg-amber-50/40 border-amber-200/60 cursor-default'
            }`}
          >
            <div className="flex items-center gap-2 min-w-0">
              {selectedClientId ? (
                <Building2 className="w-3.5 h-3.5 text-amber-700 shrink-0" />
              ) : (
                <Globe className="w-3.5 h-3.5 text-amber-700 shrink-0" />
              )}
              <span className="font-semibold text-slate-800 truncate">
                {selectedClientId ? currentClient?.name || 'Client Workspace' : 'Master Database'}
              </span>
            </div>
            {isSuperAdmin ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            ) : (
              <Lock className="w-3 h-3 text-slate-400 shrink-0" />
            )}
          </button>

          {dropdownOpen && isSuperAdmin && (
            <div className="absolute left-3 right-3 top-14 bg-white border border-amber-200 rounded-xl shadow-lg z-40 py-1 max-h-64 overflow-y-auto">
              <button
                type="button"
                onClick={() => {
                  onSelectClient(null);
                  setDropdownOpen(false);
                }}
                className="w-full px-3 py-2 text-xs text-left hover:bg-amber-50 flex items-center justify-between cursor-pointer"
              >
                <span className="font-medium text-slate-800">Master Database (All)</span>
                {selectedClientId === null && <Check className="w-3.5 h-3.5 text-amber-600" />}
              </button>
              {clients.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onSelectClient(c.id);
                    setDropdownOpen(false);
                  }}
                  className="w-full px-3 py-2 text-xs text-left hover:bg-amber-50 flex items-center justify-between cursor-pointer"
                >
                  <span className="truncate text-slate-700">{c.name}</span>
                  {selectedClientId === c.id && <Check className="w-3.5 h-3.5 text-amber-600" />}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Navigation Links */}
      <nav className="flex-1 overflow-y-auto p-2.5 space-y-1">
        {navItems
          .filter((item) => !item.hidden)
          .map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => onSelectTab(item.id)}
                title={isCollapsed ? item.label : undefined}
                className={`w-full flex items-center ${
                  isCollapsed ? 'justify-center px-2' : 'justify-between px-3'
                } py-2.5 rounded-xl text-xs font-medium transition-all cursor-pointer ${
                  active
                    ? 'bg-gradient-to-r from-amber-50 to-orange-50/80 text-amber-950 border border-amber-200/90 font-semibold shadow-2xs'
                    : 'text-slate-600 hover:bg-amber-50/50 hover:text-slate-900 border border-transparent'
                }`}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <span className={active ? 'text-amber-700' : 'text-slate-400'}>{item.icon}</span>
                  {!isCollapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!isCollapsed && item.badge !== undefined && (
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-mono font-semibold flex items-center gap-1 ${
                      active
                        ? 'bg-amber-200/70 text-amber-950'
                        : 'bg-slate-100 text-slate-600'
                    }`}
                  >
                    {item.badgePulse && <Loader2 className="w-2.5 h-2.5 animate-spin" />}
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
      </nav>

      {/* Operator Actions (Super Admin) */}
      {isSuperAdmin && !isCollapsed && (
        <div className="p-3 border-t border-amber-200/80 space-y-2 bg-amber-50/20">
          <button
            type="button"
            onClick={onOpenUpload}
            className="w-full py-2 px-3 rounded-xl btn-amber-primary text-xs flex items-center justify-center gap-2 cursor-pointer"
          >
            <UploadCloud className="w-3.5 h-3.5" />
            Upload TAM CSV
          </button>
          <div className="grid grid-cols-2 gap-1.5">
            <button
              type="button"
              onClick={onOpenEnrichment}
              className="py-1.5 px-2 rounded-lg btn-amber-soft text-[11px] flex items-center justify-center gap-1 cursor-pointer"
              title="Server Background Enrichment Queue"
            >
              {pendingQueueCount > 0 ? (
                <Loader2 className="w-3 h-3 animate-spin" />
              ) : (
                <Activity className="w-3 h-3" />
              )}
              Queue {pendingQueueCount > 0 ? `(${pendingQueueCount})` : ''}
            </button>
            <button
              type="button"
              onClick={onOpenBatchRadar}
              className="py-1.5 px-2 rounded-lg btn-amber-soft text-[11px] flex items-center justify-center gap-1 cursor-pointer"
              title="Daily Radar Sweep Control"
            >
              <Activity className="w-3 h-3" />
              Radar
            </button>
          </div>
        </div>
      )}

      {/* User Footer */}
      <div className="p-3 border-t border-amber-200/80 flex items-center justify-between gap-2">
        {!isCollapsed && (
          <div className="min-w-0">
            <div className="text-xs font-semibold text-slate-800 truncate">
              {currentUser?.fullName || currentUser?.email}
            </div>
            <div className="text-[10px] text-slate-500 uppercase tracking-wider">
              {currentUser?.role?.replace('_', ' ')}
            </div>
          </div>
        )}
        {onLogout && (
          <button
            type="button"
            onClick={onLogout}
            title="Sign Out"
            className="p-2 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 transition-colors cursor-pointer shrink-0"
          >
            <LogOut className="w-4 h-4" />
          </button>
        )}
      </div>
    </aside>
  );
};
