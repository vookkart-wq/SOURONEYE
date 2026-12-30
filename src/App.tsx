import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Toaster } from 'sonner';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  Eye,
  Info,
  PanelLeftClose,
  PanelLeftOpen,
  SlidersHorizontal
} from 'lucide-react';
import { Sidebar, type ActiveTab } from './components/Sidebar';
import { OverviewDashboard } from './components/OverviewDashboard';
import { RadarJobTable } from './components/RadarJobTable';
import { LandingPage } from './components/LandingPage';
import { LoginView } from './components/LoginView';
import { HiringTeamDrawer } from './components/HiringTeamDrawer';
import { JobDetailsDrawer } from './components/JobDetailsDrawer';
import { PersonDossierDrawer } from './components/PersonDossierDrawer';
import type { SettingsTab } from './components/SettingsView';
import {
  getCachedSessionUser,
  initAuthSync,
  logoutSession,
  restoreSession
} from './services/authService';
import {
  fetchClients,
  fetchExportsList,
  fetchJobsList,
  fetchRadarBucketCounts,
  fetchRadarMetrics
} from './services/dataService';
import { apiJson } from './services/apiClient';
import type {
  AuthUser,
  Client,
  JobFilterState,
  MasterJob,
  Person,
  RadarBucket,
  RadarBucketCounts,
  RadarMetrics
} from '@shared/types';

const TopHiringAccountsTable = lazy(() =>
  import('./components/TopHiringAccountsTable').then((m) => ({ default: m.TopHiringAccountsTable }))
);
const CompanyPoolTable = lazy(() =>
  import('./components/CompanyPoolTable').then((m) => ({ default: m.CompanyPoolTable }))
);
const PeopleDirectoryTable = lazy(() =>
  import('./components/PeopleDirectoryTable').then((m) => ({ default: m.PeopleDirectoryTable }))
);
const DownloadsView = lazy(() =>
  import('./components/DownloadsView').then((m) => ({ default: m.DownloadsView }))
);
const CreditLedgerView = lazy(() =>
  import('./components/CreditLedgerView').then((m) => ({ default: m.CreditLedgerView }))
);
const SettingsView = lazy(() =>
  import('./components/SettingsView').then((m) => ({ default: m.SettingsView }))
);
const TamUploadModal = lazy(() =>
  import('./components/TamUploadModal').then((m) => ({ default: m.TamUploadModal }))
);
const EnrichmentModal = lazy(() =>
  import('./components/EnrichmentModal').then((m) => ({ default: m.EnrichmentModal }))
);
const BatchRadarModal = lazy(() =>
  import('./components/BatchRadarModal').then((m) => ({ default: m.BatchRadarModal }))
);

const DEFAULT_FILTERS: JobFilterState = {
  workplaceTypes: [],
  seniorityLevels: [],
  employmentTypes: [],
  departments: [],
  countryRegions: [],
  locationQuery: ''
};

const ViewLoader = () => (
  <div className="flex items-center justify-center py-24 text-xs text-slate-400">Loading view…</div>
);

function getInitialAuthView(): 'home' | 'login' {
  if (typeof window === 'undefined') return 'home';
  const params = new URLSearchParams(window.location.search);
  if (
    params.get('view') === 'login' ||
    params.get('tab') === 'login' ||
    params.get('invite') !== null ||
    window.location.pathname.startsWith('/login') ||
    window.location.hash.includes('access_token')
  ) {
    return 'login';
  }
  return 'home';
}

function getSectionLabel(tab: ActiveTab): string {
  switch (tab) {
    case 'dashboard':
      return 'Executive Overview';
    case 'jobs':
      return 'Requisition Radar';
    case 'top_hiring':
      return 'Top Hiring Accounts';
    case 'companies':
      return 'Target Accounts';
    case 'people':
      return 'Decision Makers';
    case 'downloads':
      return 'Downloads & Exports';
    case 'ledger':
      return 'API Credit Ledger';
    case 'settings':
      return 'Settings';
    default:
      return 'Workspace';
  }
}

function AppToaster() {
  return (
    <Toaster
      position="bottom-right"
      toastOptions={{
        className:
          '!bg-[#FFFBEB] !border-amber-300/90 !text-amber-950 font-sans font-medium text-xs rounded-xl shadow-[0_8px_24px_rgba(217,119,6,0.14)]',
        classNames: {
          toast:
            '!bg-[#FFFBEB] !border-amber-300/90 !text-amber-950 font-sans font-medium text-xs rounded-xl shadow-[0_8px_24px_rgba(217,119,6,0.14)]',
          success: '!bg-[#FFFBEB] !border-amber-300/90 !text-amber-950 shadow-[0_8px_24px_rgba(217,119,6,0.14)]',
          info: '!bg-[#FFFBEB] !border-amber-300/90 !text-amber-950 shadow-[0_8px_24px_rgba(217,119,6,0.14)]',
          warning: '!bg-[#FFFBEB] !border-amber-400 !text-amber-950 shadow-[0_8px_24px_rgba(217,119,6,0.14)]',
          error: '!bg-[#FEF2F2] !border-rose-300/90 !text-rose-950 shadow-[0_8px_24px_rgba(244,63,94,0.12)]',
          loading: '!bg-[#FFFBEB] !border-amber-300/90 !text-amber-950 shadow-[0_8px_24px_rgba(217,119,6,0.14)]'
        }
      }}
      icons={{
        success: (
          <div className="w-5 h-5 rounded-full bg-amber-100/90 border border-amber-300/80 flex items-center justify-center text-amber-700 shrink-0">
            <Check className="w-3.5 h-3.5 text-amber-700 stroke-[2.8]" />
          </div>
        ),
        info: (
          <div className="w-5 h-5 rounded-full bg-amber-100/90 border border-amber-300/80 flex items-center justify-center text-amber-700 shrink-0">
            <Info className="w-3.5 h-3.5 text-amber-700 stroke-[2.5]" />
          </div>
        ),
        warning: (
          <div className="w-5 h-5 rounded-full bg-amber-100/90 border border-amber-300/80 flex items-center justify-center text-amber-700 shrink-0">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-700 stroke-[2.5]" />
          </div>
        ),
        error: (
          <div className="w-5 h-5 rounded-full bg-rose-100/90 border border-rose-300/80 flex items-center justify-center text-rose-700 shrink-0">
            <AlertCircle className="w-3.5 h-3.5 text-rose-700 stroke-[2.5]" />
          </div>
        )
      }}
    />
  );
}

export default function App() {
  const initialParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();

  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => getCachedSessionUser());
  const [authView, setAuthView] = useState<'home' | 'login'>(getInitialAuthView);
  const [showPublicHome, setShowPublicHome] = useState<boolean>(
    () => typeof window !== 'undefined' && initialParams.get('view') === 'home'
  );

  const [activeTab, setActiveTab] = useState<ActiveTab>(
    () => (initialParams.get('tab') as ActiveTab) || 'dashboard'
  );
  const [bucket, setBucket] = useState<RadarBucket>(
    () => (initialParams.get('bucket') as RadarBucket) || 'today'
  );
  const [clients, setClients] = useState<Client[]>([]);
  const [selectedClientId, setSelectedClientId] = useState<string | null>(() => {
    const cached = getCachedSessionUser();
    if (cached && cached.role !== 'super_admin') return cached.clientId;
    return initialParams.get('client') || null;
  });
  const [viewMode, setViewMode] = useState<'admin' | 'client'>(() => {
    const cached = getCachedSessionUser();
    if (cached && cached.role !== 'super_admin') return 'client';
    if (initialParams.get('mode') === 'client') return 'client';
    return 'admin';
  });

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('souroneye_sidebar_collapsed');
      if (saved !== null) return saved === 'true';
    }
    return false;
  });
  const [manualCollapse, setManualCollapse] = useState(false);

  const [metrics, setMetrics] = useState<RadarMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);
  const [totalPeopleCount, setTotalPeopleCount] = useState(0);

  const [jobs, setJobs] = useState<MasterJob[]>([]);
  const [jobsHasMore, setJobsHasMore] = useState(false);
  const [todayJobsCount, setTodayJobsCount] = useState(0);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobSearch, setJobSearch] = useState('');
  const [debouncedJobSearch, setDebouncedJobSearch] = useState('');
  const [jobPage, setJobPage] = useState(1);
  const [jobPageSize, setJobPageSize] = useState(25);
  const [selectedJobIds, setSelectedJobIds] = useState<Set<string>>(new Set());
  const [filters, setFilters] = useState<JobFilterState>(DEFAULT_FILTERS);
  const [bucketCounts, setBucketCounts] = useState<RadarBucketCounts>({
    today: 0,
    week: 0,
    month: 0,
    older: 0,
    all: 0
  });

  const [peopleBridgeDomains, setPeopleBridgeDomains] = useState<string[]>([]);
  const [pendingExportsCount, setPendingExportsCount] = useState(0);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('general');
  const [refreshTrigger] = useState(0);

  // Drawers & Modals
  const [drawerJob, setDrawerJob] = useState<MasterJob | null>(null);
  const [hiringTeamJob, setHiringTeamJob] = useState<MasterJob | null>(null);
  const [hiringTeamInitialTab, setHiringTeamInitialTab] = useState<'hiring_team' | 'all_contacts'>('hiring_team');
  const [dossierState, setDossierState] = useState<{ person: Person; job?: MasterJob } | null>(null);
  const [lastEnrichedPerson, setLastEnrichedPerson] = useState<Person | null>(null);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [enrichmentModalOpen, setEnrichmentModalOpen] = useState(false);
  const [radarModalOpen, setRadarModalOpen] = useState(false);

  // Sync Supabase auth & backend cookie on mount and via onAuthStateChange
  useEffect(() => {
    restoreSession().then((user) => {
      setCurrentUser(user);
      if (user && user.role !== 'super_admin') {
        setSelectedClientId(user.clientId);
        setViewMode('client');
      }
    });
    const unsubscribe = initAuthSync((user) => {
      setCurrentUser(user);
      if (user && user.role !== 'super_admin') {
        setSelectedClientId(user.clientId);
        setViewMode('client');
      }
    });
    return unsubscribe;
  }, []);

  // Sync browser back/forward button navigation
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      setAuthView(getInitialAuthView());
      setShowPublicHome(params.get('view') === 'home');
      const urlTab = params.get('tab') as ActiveTab | null;
      if (urlTab) setActiveTab(urlTab);
      const urlBucket = params.get('bucket') as RadarBucket | null;
      if (urlBucket) setBucket(urlBucket);
      const urlClient = params.get('client');
      if (urlClient !== null) setSelectedClientId(urlClient || null);
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Dynamic document title
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const activeClient = clients.find((c) => c.id === selectedClientId);
    const brand = activeClient?.name?.trim() || currentUser?.clientName?.trim() || 'Souron Eye';
    document.title = `${brand} — Autonomous Recruitment Intelligence & 24/7 Hiring Signal Infrastructure`;
  }, [clients, selectedClientId, currentUser?.clientName]);

  // Auto-collapse sidebar on compact laptop viewports when browsing Job Board
  useEffect(() => {
    if (typeof window === 'undefined' || manualCollapse) return;
    if (window.innerWidth < 1440) {
      setIsSidebarCollapsed(activeTab === 'jobs');
    }
  }, [activeTab, manualCollapse]);

  // Sync URL query params for deep-linking
  useEffect(() => {
    if (!currentUser || showPublicHome || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    url.searchParams.delete('view');
    url.searchParams.set('tab', activeTab);
    if (activeTab === 'jobs') url.searchParams.set('bucket', bucket);
    else url.searchParams.delete('bucket');
    if (selectedClientId) url.searchParams.set('client', selectedClientId);
    else url.searchParams.delete('client');
    window.history.replaceState({}, '', url.pathname + url.search);
  }, [currentUser, showPublicHome, activeTab, bucket, selectedClientId]);

  const loadClients = useCallback(() => {
    if (!currentUser) return;
    fetchClients().then(setClients).catch(() => {});
  }, [currentUser]);

  const loadMetricsAndCounts = useCallback(() => {
    if (!currentUser) return;
    setMetricsLoading(true);
    // Keep Monitored ICP cached in metrics_summary; use live bucket counts for the 4 job cards
    // so Overview and Job Board always match 100%.
    Promise.all([
      fetchRadarMetrics(selectedClientId),
      fetchRadarBucketCounts({ clientId: selectedClientId }).catch(() => null)
    ])
      .then(([summary, liveBuckets]) => {
        setMetrics(
          liveBuckets
            ? {
                ...summary,
                jobsToday: liveBuckets.today,
                jobsWeek: liveBuckets.week,
                jobsMonth: liveBuckets.month,
                jobsOlder: liveBuckets.older,
                totalJobs: liveBuckets.all
              }
            : summary
        );
        setTotalPeopleCount(summary.totalPeople || 0);
        if (liveBuckets) {
          setBucketCounts(liveBuckets);
          setTodayJobsCount(liveBuckets.today);
        }
      })
      .finally(() => setMetricsLoading(false));
    fetchExportsList(selectedClientId)
      .then((res) => setPendingExportsCount((res.exports || []).filter((e) => e.status === 'processing').length))
      .catch(() => {});
    const qs = selectedClientId ? `?clientId=${encodeURIComponent(selectedClientId)}` : '';
    apiJson<{ pendingCompanies: number }>(`/api/tam/jobs${qs}`)
      .then((res) => setPendingQueueCount(res.pendingCompanies || 0))
      .catch(() => {});
  }, [currentUser, selectedClientId]);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedJobSearch(jobSearch), 250);
    return () => clearTimeout(t);
  }, [jobSearch]);

  const loadJobs = useCallback(() => {
    if (!currentUser || activeTab !== 'jobs') return;
    setJobsLoading(true);
    Promise.all([
      fetchJobsList({
        bucket,
        clientId: selectedClientId,
        search: debouncedJobSearch,
        page: jobPage,
        pageSize: jobPageSize,
        filters
      }),
      fetchRadarBucketCounts({ clientId: selectedClientId, search: debouncedJobSearch, filters })
    ])
      .then(([listRes, countsRes]) => {
        setJobs(listRes.jobs);
        setJobsHasMore(listRes.hasMore);
        setBucketCounts(countsRes);
        setTodayJobsCount(countsRes.today);
      })
      .finally(() => setJobsLoading(false));
  }, [currentUser, activeTab, bucket, selectedClientId, debouncedJobSearch, jobPage, jobPageSize, filters]);

  useEffect(() => {
    loadClients();
    loadMetricsAndCounts();
  }, [loadClients, loadMetricsAndCounts]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  const handleToggleSidebar = () => {
    setIsSidebarCollapsed((p) => {
      const next = !p;
      try {
        localStorage.setItem('souroneye_sidebar_collapsed', String(next));
      } catch {}
      return next;
    });
    setManualCollapse(true);
  };

  const handleToggleViewMode = (mode: 'admin' | 'client') => {
    if (currentUser?.role !== 'super_admin') return;
    setViewMode(mode);
    if (mode === 'client') {
      if (!selectedClientId && clients.length > 0) {
        setSelectedClientId(clients[0].id);
      }
      if (activeTab === 'people' || activeTab === 'ledger') {
        setActiveTab('dashboard');
      }
    }
  };

  if (!currentUser) {
    if (authView === 'login') {
      return (
        <>
          <AppToaster />
          <LoginView
            onBack={() => {
              setAuthView('home');
              try {
                const url = new URL(window.location.href);
                url.searchParams.delete('view');
                window.history.pushState({}, '', url.pathname + url.search);
              } catch {}
            }}
            onLogin={(user) => {
              setCurrentUser(user);
              setShowPublicHome(false);
              if (user.role !== 'super_admin') {
                setSelectedClientId(user.clientId);
                setViewMode('client');
              } else {
                setViewMode('admin');
              }
            }}
          />
        </>
      );
    }
    return (
      <>
        <AppToaster />
        <LandingPage
          isLoggedIn={false}
          onLoginClick={() => {
            setAuthView('login');
            try {
              const url = new URL(window.location.href);
              url.searchParams.set('view', 'login');
              window.history.pushState({}, '', url.pathname + url.search);
            } catch {}
          }}
        />
      </>
    );
  }

  if (showPublicHome) {
    return (
      <>
        <AppToaster />
        <LandingPage
          isLoggedIn={true}
          onLoginClick={() => {
            setShowPublicHome(false);
            try {
              const url = new URL(window.location.href);
              url.searchParams.delete('view');
              window.history.pushState({}, '', url.pathname + url.search);
            } catch {}
          }}
        />
      </>
    );
  }

  const isSuperAdmin = currentUser.role === 'super_admin';
  const effectiveViewMode: 'admin' | 'client' = isSuperAdmin ? viewMode : 'client';
  const currentClient = clients.find((c) => c.id === selectedClientId);

  const openCompanyRosterDrawer = (account: {
    companyId: string;
    companyName: string;
    domain?: string;
    logoUrl?: string | null;
    headquarters?: string | null;
    employeeRange?: string | null;
    linkedinHeadcount?: number | null;
    linkedinUrl?: string | null;
    createdAt?: string;
    job?: MasterJob;
  }) => {
    setHiringTeamInitialTab('all_contacts');
    if (account.job) {
      setHiringTeamJob(account.job);
      return;
    }
    setHiringTeamJob({
      id: `company-${account.companyId}`,
      company_id: account.companyId,
      linkedin_job_id: `company-${account.companyId}`,
      title: 'Company Directory',
      location: account.headquarters || '',
      workplace_type: 'On-site',
      employment_type: 'Full-time',
      seniority_level: 'Not Applicable',
      department: 'All Departments',
      posted_date: account.createdAt || new Date().toISOString(),
      job_url: account.linkedinUrl || '',
      created_at: account.createdAt || new Date().toISOString(),
      company_name: account.companyName,
      company_domain: account.domain ?? undefined,
      company_logo: account.logoUrl ?? undefined,
      company_employee_range: account.employeeRange ?? undefined,
      company_linkedin_headcount: account.linkedinHeadcount ?? undefined
    });
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      <AppToaster />

      <Sidebar
        activeTab={activeTab}
        onSelectTab={(tab) => {
          if (tab === 'settings') setSettingsTab('general');
          setActiveTab(tab);
        }}
        onOpenManageAgencies={() => {
          setSettingsTab('agencies');
          setActiveTab('settings');
        }}
        onOpenHome={() => {
          setShowPublicHome(true);
          try {
            const url = new URL(window.location.href);
            url.searchParams.set('view', 'home');
            window.history.pushState({}, '', url.pathname + url.search);
          } catch {}
        }}
        clients={clients}
        selectedClientId={selectedClientId}
        onSelectClient={(cid) => {
          setSelectedClientId(cid);
          setJobPage(1);
          setSelectedJobIds(new Set());
        }}
        onOpenUpload={() => setUploadModalOpen(true)}
        onOpenBatchRadar={() => setRadarModalOpen(true)}
        onOpenEnrichment={() => setEnrichmentModalOpen(true)}
        freshJobsToday={metrics?.jobsToday ?? 0}
        pendingExportsCount={pendingExportsCount}
        pendingQueueCount={pendingQueueCount}
        viewMode={effectiveViewMode}
        currentUser={currentUser}
        isCollapsed={isSidebarCollapsed}
        onLogout={async () => {
          await logoutSession();
          setCurrentUser(null);
          setSelectedClientId(null);
          setViewMode('admin');
          setSelectedJobIds(new Set());
          setDrawerJob(null);
          setHiringTeamJob(null);
          setDossierState(null);
          setLastEnrichedPerson(null);
          setActiveTab('dashboard');
          setShowPublicHome(false);
          setAuthView('home');
          try {
            window.history.replaceState({}, '', '/');
          } catch {}
        }}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="h-14 bg-white/95 backdrop-blur border-b border-amber-200/80 px-5 flex items-center justify-between sticky top-0 z-20 gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              type="button"
              onClick={handleToggleSidebar}
              className="p-1.5 rounded-lg border border-amber-200 text-slate-600 hover:bg-amber-50 cursor-pointer shrink-0"
              title={isSidebarCollapsed ? 'Expand Sidebar' : 'Collapse Sidebar'}
            >
              {isSidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4 text-amber-600" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
            <div className="flex items-center gap-1.5 min-w-0 truncate">
              <span className="text-[11px] font-mono uppercase tracking-wider text-slate-500 font-semibold hidden sm:inline">
                {selectedClientId ? currentClient?.name || 'Workspace' : 'Workspace'} /
              </span>
              <h1 className="text-sm font-bold text-slate-900 truncate">
                {getSectionLabel(activeTab)}
              </h1>
            </div>
          </div>

          <div className="flex items-center gap-2.5 shrink-0">
            {isSuperAdmin && (
              <div className="apple-segmented hidden sm:inline-flex">
                <button
                  type="button"
                  onClick={() => handleToggleViewMode('client')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                    effectiveViewMode === 'client'
                      ? 'bg-gradient-to-r from-amber-600 to-orange-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <Eye className="w-3.5 h-3.5" />
                  <span>Client View</span>
                </button>
                <button
                  type="button"
                  onClick={() => handleToggleViewMode('admin')}
                  className={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-semibold transition-all cursor-pointer ${
                    effectiveViewMode === 'admin'
                      ? 'bg-gradient-to-r from-amber-600 to-orange-600 text-white shadow-xs'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>Admin Console</span>
                </button>
              </div>
            )}
          </div>
        </header>

        {/* Main View */}
        <main className="flex-1 p-4 max-w-[1920px] w-full mx-auto">
          {activeTab === 'dashboard' && (
            <OverviewDashboard
              metrics={metrics}
              totalPeopleCount={totalPeopleCount}
              loading={metricsLoading}
              selectedClientId={selectedClientId}
              clientName={currentClient?.name}
              viewMode={effectiveViewMode}
              isSuperAdmin={isSuperAdmin}
              refreshTrigger={refreshTrigger}
              onRefresh={loadMetricsAndCounts}
              onNavigateToJobs={(b, q) => {
                if (b) setBucket(b);
                if (q !== undefined) setJobSearch(q);
                setJobPage(1);
                setActiveTab('jobs');
              }}
              onNavigateToCompanies={() => setActiveTab('companies')}
              onNavigateToTopHiring={() => setActiveTab('top_hiring')}
              onOpenJobDetails={(j) => setDrawerJob(j)}
            />
          )}

          {activeTab === 'jobs' && (
            <RadarJobTable
              jobs={jobs}
              hasMore={jobsHasMore}
              todayCount={todayJobsCount}
              loading={jobsLoading}
              bucket={bucket}
              bucketCounts={bucketCounts}
              onSelectBucket={(b) => {
                setBucket(b);
                setJobPage(1);
              }}
              search={jobSearch}
              onSearchChange={(q) => {
                setJobSearch(q);
                setJobPage(1);
              }}
              page={jobPage}
              pageSize={jobPageSize}
              onPageChange={setJobPage}
              onPageSizeChange={(sz) => {
                setJobPageSize(sz);
                setJobPage(1);
              }}
              filters={filters}
              onFiltersChange={(next) => {
                setFilters(next);
                setJobPage(1);
              }}
              onResetFilters={() => {
                setFilters(DEFAULT_FILTERS);
                setJobSearch('');
                setJobPage(1);
              }}
              selectedClientId={selectedClientId}
              isSuperAdmin={isSuperAdmin && effectiveViewMode === 'admin'}
              selectedIds={selectedJobIds}
              onSelectionChange={setSelectedJobIds}
              onOpenJobDetails={(j) => setDrawerJob(j)}
              onOpenHiringTeam={(j) => {
                setHiringTeamInitialTab('hiring_team');
                setHiringTeamJob(j);
              }}
              onOpenExports={() => setActiveTab('downloads')}
              exportsCount={pendingExportsCount}
              onFindPeopleDomains={(domains) => {
                setPeopleBridgeDomains(domains);
                if (isSuperAdmin && effectiveViewMode !== 'admin') {
                  setViewMode('admin');
                }
                setActiveTab('people');
              }}
              onExportQueued={loadMetricsAndCounts}
            />
          )}

          <Suspense fallback={<ViewLoader />}>
            {activeTab === 'top_hiring' && (
              <TopHiringAccountsTable
                selectedClientId={selectedClientId}
                viewMode={effectiveViewMode}
                onViewCompanyJobs={(companyName) => {
                  setJobSearch(companyName);
                  setBucket('all');
                  setJobPage(1);
                  setActiveTab('jobs');
                }}
                onOpenContacts={(acc) => openCompanyRosterDrawer(acc)}
              />
            )}

            {activeTab === 'companies' && (
              <CompanyPoolTable
                selectedClientId={selectedClientId}
                isSuperAdmin={isSuperAdmin && effectiveViewMode === 'admin'}
                refreshTrigger={refreshTrigger}
                onRefreshMetrics={loadMetricsAndCounts}
                onOpenCompanyRoster={(comp) =>
                  openCompanyRosterDrawer({
                    companyId: comp.id,
                    companyName: comp.name,
                    domain: comp.domain ?? undefined,
                    logoUrl: comp.logo_url,
                    headquarters: comp.headquarters,
                    employeeRange: comp.employee_range,
                    linkedinHeadcount: comp.linkedin_headcount,
                    linkedinUrl: comp.linkedin_url,
                    createdAt: comp.created_at
                  })
                }
              />
            )}

            {activeTab === 'people' && isSuperAdmin && effectiveViewMode === 'admin' && (
              <PeopleDirectoryTable
                selectedClientId={selectedClientId}
                initialDomains={peopleBridgeDomains}
                viewMode={effectiveViewMode}
                refreshTrigger={refreshTrigger}
                onOpenDossier={(person) => setDossierState({ person })}
              />
            )}

            {activeTab === 'downloads' && (
              <DownloadsView
                selectedClientId={selectedClientId}
                refreshTrigger={refreshTrigger}
                onExportsChanged={loadMetricsAndCounts}
                onGoToJobs={() => setActiveTab('jobs')}
              />
            )}

            {activeTab === 'ledger' && isSuperAdmin && effectiveViewMode === 'admin' && (
              <CreditLedgerView
                selectedClientId={selectedClientId}
                clients={clients}
                refreshTrigger={refreshTrigger}
              />
            )}

            {activeTab === 'settings' && (
              <SettingsView
                initialTab={settingsTab}
                selectedClientId={selectedClientId}
                clients={clients}
                currentUser={currentUser}
                viewMode={effectiveViewMode}
                onRefreshClients={loadClients}
                onSelectClient={setSelectedClientId}
              />
            )}
          </Suspense>
        </main>
      </div>

      {/* Drawers */}
      <JobDetailsDrawer
        job={drawerJob}
        onClose={() => setDrawerJob(null)}
        onOpenHiringTeam={(j) => {
          setDrawerJob(null);
          setHiringTeamInitialTab('hiring_team');
          setHiringTeamJob(j);
        }}
        onJobUpdated={(updated) => {
          setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
        }}
      />

      <HiringTeamDrawer
        job={hiringTeamJob}
        initialTab={hiringTeamInitialTab}
        selectedClientId={selectedClientId}
        viewMode={effectiveViewMode}
        lastEnrichedPerson={lastEnrichedPerson}
        onClose={() => setHiringTeamJob(null)}
        onOpenDossier={(person, job) => setDossierState({ person, job })}
        onJobUpdated={(updated) => {
          setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
          setHiringTeamJob((prev) => (prev?.id === updated.id ? { ...prev, ...updated } : prev));
        }}
      />

      <PersonDossierDrawer
        person={dossierState?.person || null}
        contextJob={dossierState?.job}
        selectedClientId={selectedClientId}
        onClose={() => setDossierState(null)}
        onPersonUpdated={(updated) => {
          setLastEnrichedPerson(updated);
          setDossierState((prev) => (prev ? { ...prev, person: updated } : null));
        }}
      />

      {/* Modals */}
      <Suspense fallback={null}>
        {uploadModalOpen && (
          <TamUploadModal
            isOpen={uploadModalOpen}
            onClose={() => setUploadModalOpen(false)}
            clients={clients}
            defaultClientId={selectedClientId}
            onSuccess={loadMetricsAndCounts}
          />
        )}
        {enrichmentModalOpen && (
          <EnrichmentModal
            isOpen={enrichmentModalOpen}
            onClose={() => setEnrichmentModalOpen(false)}
            selectedClientId={selectedClientId}
            onUpdated={loadMetricsAndCounts}
          />
        )}
        {radarModalOpen && (
          <BatchRadarModal
            isOpen={radarModalOpen}
            onClose={() => setRadarModalOpen(false)}
            onSweepStarted={loadMetricsAndCounts}
          />
        )}
      </Suspense>
    </div>
  );
}
