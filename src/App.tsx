import { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { Toaster } from 'sonner';
import { PanelLeftClose, PanelLeftOpen, RefreshCw } from 'lucide-react';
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
  logoutSession,
  restoreSession
} from './services/authService';
import {
  fetchClients,
  fetchExportsList,
  fetchJobFacetCounts,
  fetchJobsList,
  fetchPipelineCount,
  fetchRadarBucketCounts,
  fetchRadarMetrics
} from './services/dataService';
import { apiJson } from './services/apiClient';
import type {
  AuthUser,
  Client,
  JobFacetCounts,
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
const OutreachStudioView = lazy(() =>
  import('./components/OutreachStudioView').then((m) => ({ default: m.OutreachStudioView }))
);
const PipelineBoard = lazy(() =>
  import('./components/PipelineBoard').then((m) => ({ default: m.PipelineBoard }))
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

export default function App() {
  const initialParams =
    typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : new URLSearchParams();

  const [currentUser, setCurrentUser] = useState<AuthUser | null>(() => getCachedSessionUser());
  const [authView, setAuthView] = useState<'home' | 'login'>(() => {
    if (typeof window === 'undefined') return 'home';
    if (
      initialParams.get('view') === 'login' ||
      initialParams.get('invite') !== null ||
      window.location.pathname.startsWith('/login') ||
      window.location.hash.includes('access_token')
    ) {
      return 'login';
    }
    return 'home';
  });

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

  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [manualCollapse, setManualCollapse] = useState(false);

  const [metrics, setMetrics] = useState<RadarMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);

  const [jobs, setJobs] = useState<MasterJob[]>([]);
  const [totalJobsCount, setTotalJobsCount] = useState(0);
  const [jobsLoading, setJobsLoading] = useState(false);
  const [jobSearch, setJobSearch] = useState('');
  const [jobPage, setJobPage] = useState(1);
  const [filters, setFilters] = useState<JobFilterState>(DEFAULT_FILTERS);
  const [bucketCounts, setBucketCounts] = useState<RadarBucketCounts>({
    today: 0,
    week: 0,
    month: 0,
    older: 0,
    all: 0
  });
  const [facets, setFacets] = useState<JobFacetCounts>({
    workplace_type: {},
    seniority_level: {},
    employment_type: {},
    department: {},
    country_region: {}
  });

  const [peopleBridgeDomains, setPeopleBridgeDomains] = useState<string[]>([]);
  const [outreachJobId, setOutreachJobId] = useState<string | null>(initialParams.get('jobId'));
  const [outreachPersonId, setOutreachPersonId] = useState<string | null>(initialParams.get('personId'));

  const [pipelineCount, setPipelineCount] = useState(0);
  const [pendingExportsCount, setPendingExportsCount] = useState(0);
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [settingsTab] = useState<SettingsTab>('general');

  // Drawers & Modals
  const [drawerJob, setDrawerJob] = useState<MasterJob | null>(null);
  const [hiringTeamJob, setHiringTeamJob] = useState<MasterJob | null>(null);
  const [hiringTeamInitialTab, setHiringTeamInitialTab] = useState<'hiring_team' | 'all_contacts'>('hiring_team');
  const [dossierState, setDossierState] = useState<{ person: Person; job?: MasterJob } | null>(null);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [enrichmentModalOpen, setEnrichmentModalOpen] = useState(false);
  const [radarModalOpen, setRadarModalOpen] = useState(false);

  // Sync Supabase auth & backend cookie on mount
  useEffect(() => {
    restoreSession().then((user) => {
      setCurrentUser(user);
      if (user && user.role !== 'super_admin') {
        setSelectedClientId(user.clientId);
      }
    });
  }, []);

  // Auto-collapse sidebar on compact laptop viewports when browsing Job Board
  useEffect(() => {
    if (typeof window === 'undefined' || manualCollapse) return;
    if (window.innerWidth < 1440) {
      setIsSidebarCollapsed(activeTab === 'jobs');
    }
  }, [activeTab, manualCollapse]);

  // Sync URL query params for deep-linking
  useEffect(() => {
    if (!currentUser || typeof window === 'undefined') return;
    const url = new URL(window.location.href);
    url.searchParams.set('tab', activeTab);
    if (activeTab === 'jobs') url.searchParams.set('bucket', bucket);
    else url.searchParams.delete('bucket');
    if (selectedClientId) url.searchParams.set('client', selectedClientId);
    else url.searchParams.delete('client');
    window.history.replaceState({}, '', url.pathname + url.search);
  }, [currentUser, activeTab, bucket, selectedClientId]);

  const loadClients = useCallback(() => {
    if (!currentUser) return;
    fetchClients().then(setClients).catch(() => {});
  }, [currentUser]);

  const loadMetricsAndCounts = useCallback(() => {
    if (!currentUser) return;
    setMetricsLoading(true);
    fetchRadarMetrics(selectedClientId)
      .then(setMetrics)
      .finally(() => setMetricsLoading(false));
    fetchPipelineCount(selectedClientId).then(setPipelineCount).catch(() => {});
    fetchExportsList(selectedClientId)
      .then((res) => setPendingExportsCount((res.exports || []).filter((e) => e.status === 'processing').length))
      .catch(() => {});
    apiJson<{ pendingCompanies: number }>('/api/tam/jobs')
      .then((res) => setPendingQueueCount(res.pendingCompanies || 0))
      .catch(() => {});
  }, [currentUser, selectedClientId]);

  const loadJobs = useCallback(() => {
    if (!currentUser || activeTab !== 'jobs') return;
    setJobsLoading(true);
    Promise.all([
      fetchJobsList({
        bucket,
        clientId: selectedClientId,
        search: jobSearch,
        page: jobPage,
        pageSize: 25,
        filters
      }),
      fetchRadarBucketCounts({ clientId: selectedClientId, search: jobSearch, filters }),
      fetchJobFacetCounts(selectedClientId, jobSearch)
    ])
      .then(([listRes, countsRes, facetsRes]) => {
        setJobs(listRes.jobs);
        setTotalJobsCount(listRes.totalCount);
        setBucketCounts(countsRes);
        setFacets(facetsRes);
      })
      .finally(() => setJobsLoading(false));
  }, [currentUser, activeTab, bucket, selectedClientId, jobSearch, jobPage, filters]);

  useEffect(() => {
    loadClients();
    loadMetricsAndCounts();
  }, [loadClients, loadMetricsAndCounts]);

  useEffect(() => {
    loadJobs();
  }, [loadJobs]);

  if (!currentUser) {
    if (authView === 'login') {
      return (
        <>
          <Toaster position="top-right" richColors />
          <LoginView
            onBack={() => setAuthView('home')}
            onLogin={(user) => {
              setCurrentUser(user);
              if (user.role !== 'super_admin') setSelectedClientId(user.clientId);
            }}
          />
        </>
      );
    }
    return (
      <>
        <Toaster position="top-right" richColors />
        <LandingPage onLoginClick={() => setAuthView('login')} />
      </>
    );
  }

  const isSuperAdmin = currentUser.role === 'super_admin';
  const viewMode: 'admin' | 'client' = isSuperAdmin && !selectedClientId ? 'admin' : 'client';

  const handleOpenOutreach = (jobId: string | null, personId?: string) => {
    setOutreachJobId(jobId);
    setOutreachPersonId(personId || null);
    setDrawerJob(null);
    setHiringTeamJob(null);
    setDossierState(null);
    setActiveTab('outreach');
  };

  return (
    <div className="min-h-screen bg-[#F8FAFC] flex">
      <Toaster position="top-right" richColors />

      <Sidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        clients={clients}
        selectedClientId={selectedClientId}
        onSelectClient={(cid) => {
          setSelectedClientId(cid);
          setJobPage(1);
        }}
        onOpenUpload={() => setUploadModalOpen(true)}
        onOpenBatchRadar={() => setRadarModalOpen(true)}
        onOpenEnrichment={() => setEnrichmentModalOpen(true)}
        freshJobsToday={metrics?.jobsToday ?? 0}
        pipelineCount={pipelineCount}
        pendingExportsCount={pendingExportsCount}
        pendingQueueCount={pendingQueueCount}
        viewMode={viewMode}
        currentUser={currentUser}
        isCollapsed={isSidebarCollapsed}
        onLogout={async () => {
          await logoutSession();
          setCurrentUser(null);
          setAuthView('home');
        }}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar */}
        <header className="h-14 bg-white/90 backdrop-blur border-b border-amber-200/80 px-5 flex items-center justify-between sticky top-0 z-20">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                setIsSidebarCollapsed((p) => !p);
                setManualCollapse(true);
              }}
              className="p-1.5 rounded-lg border border-amber-200 text-slate-600 hover:bg-amber-50 cursor-pointer"
              title="Toggle Sidebar"
            >
              {isSidebarCollapsed ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
            <h1 className="text-sm font-bold text-slate-900 capitalize">
              {activeTab.replace('_', ' ')}
            </h1>
          </div>

          <button
            type="button"
            onClick={() => {
              loadMetricsAndCounts();
              loadJobs();
            }}
            className="px-3 py-1.5 rounded-xl btn-amber-soft text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            Refresh
          </button>
        </header>

        {/* Main View */}
        <main className="flex-1 p-5 max-w-[1600px] w-full mx-auto">
          {activeTab === 'dashboard' && (
            <OverviewDashboard
              metrics={metrics}
              loading={metricsLoading}
              selectedClientId={selectedClientId}
              isSuperAdmin={isSuperAdmin}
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
              totalCount={totalJobsCount}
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
              pageSize={25}
              onPageChange={setJobPage}
              filters={filters}
              facets={facets}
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
              isSuperAdmin={isSuperAdmin}
              onOpenJobDetails={(j) => setDrawerJob(j)}
              onOpenHiringTeam={(j) => {
                setHiringTeamInitialTab('hiring_team');
                setHiringTeamJob(j);
              }}
              onOpenOutreach={(jobId) => handleOpenOutreach(jobId)}
              onFindPeopleDomains={(domains) => {
                setPeopleBridgeDomains(domains);
                setActiveTab('people');
              }}
              onExportQueued={loadMetricsAndCounts}
            />
          )}

          <Suspense fallback={<ViewLoader />}>
            {activeTab === 'top_hiring' && (
              <TopHiringAccountsTable
                selectedClientId={selectedClientId}
                onViewCompanyJobs={(companyName) => {
                  setJobSearch(companyName);
                  setBucket('all');
                  setJobPage(1);
                  setActiveTab('jobs');
                }}
              />
            )}

            {activeTab === 'companies' && (
              <CompanyPoolTable
                selectedClientId={selectedClientId}
                isSuperAdmin={isSuperAdmin}
                onRefreshMetrics={loadMetricsAndCounts}
                onOpenCompanyRoster={(comp) => {
                  setHiringTeamInitialTab('all_contacts');
                  setHiringTeamJob({
                    id: `company-${comp.id}`,
                    company_id: comp.id,
                    linkedin_job_id: `company-${comp.id}`,
                    title: 'Company Directory',
                    location: comp.headquarters || '',
                    workplace_type: 'On-site',
                    employment_type: 'Full-time',
                    seniority_level: 'Not Applicable',
                    department: 'All Departments',
                    posted_date: comp.created_at,
                    job_url: comp.linkedin_url || '',
                    created_at: comp.created_at,
                    company_name: comp.name,
                    company_domain: comp.domain ?? undefined,
                    company_logo: comp.logo_url ?? undefined,
                    company_employee_range: comp.employee_range ?? undefined,
                    company_linkedin_headcount: comp.linkedin_headcount ?? undefined
                  });
                }}
              />
            )}

            {activeTab === 'people' && isSuperAdmin && (
              <PeopleDirectoryTable
                selectedClientId={selectedClientId}
                initialDomains={peopleBridgeDomains}
                onOpenDossier={(person) => setDossierState({ person })}
                onPipelineUpdated={loadMetricsAndCounts}
              />
            )}

            {activeTab === 'outreach' && (
              <OutreachStudioView
                selectedClientId={selectedClientId}
                initialJobId={outreachJobId}
                initialPersonId={outreachPersonId}
                onPipelineUpdated={loadMetricsAndCounts}
              />
            )}

            {activeTab === 'pipeline' && (
              <PipelineBoard
                selectedClientId={selectedClientId}
                onOpenDossier={(person) => setDossierState({ person })}
                onOpenOutreach={handleOpenOutreach}
                onCountChange={loadMetricsAndCounts}
              />
            )}

            {activeTab === 'downloads' && (
              <DownloadsView
                selectedClientId={selectedClientId}
                onExportsChanged={loadMetricsAndCounts}
              />
            )}

            {activeTab === 'ledger' && isSuperAdmin && (
              <CreditLedgerView selectedClientId={selectedClientId} />
            )}

            {activeTab === 'settings' && (
              <SettingsView
                initialTab={settingsTab}
                selectedClientId={selectedClientId}
                clients={clients}
                currentUser={currentUser}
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
        onOpenOutreach={(jobId, personId) => handleOpenOutreach(jobId, personId)}
        onJobUpdated={(updated) => {
          setJobs((prev) => prev.map((j) => (j.id === updated.id ? updated : j)));
        }}
      />

      <HiringTeamDrawer
        job={hiringTeamJob}
        initialTab={hiringTeamInitialTab}
        selectedClientId={selectedClientId}
        onClose={() => setHiringTeamJob(null)}
        onOpenDossier={(person, job) => setDossierState({ person, job })}
        onOpenOutreach={(jobId, personId) => handleOpenOutreach(jobId, personId)}
        onPipelineUpdated={loadMetricsAndCounts}
      />

      <PersonDossierDrawer
        person={dossierState?.person || null}
        contextJob={dossierState?.job}
        selectedClientId={selectedClientId}
        onClose={() => setDossierState(null)}
        onPersonUpdated={(updated) =>
          setDossierState((prev) => (prev ? { ...prev, person: updated } : null))
        }
        onOpenOutreach={(jobId, personId) => handleOpenOutreach(jobId, personId)}
        onPipelineUpdated={loadMetricsAndCounts}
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
