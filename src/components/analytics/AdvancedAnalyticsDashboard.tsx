import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  Calendar,
  Filter,
  RefreshCw,
  Zap,
  ZapOff,
  AlertCircle,
  Clock,
} from 'lucide-react';
import { apiFetch } from '../../utils/api';
import { AnalyticsOverviewTab } from './AnalyticsOverviewTab';
import { TamilNaduMap } from './TamilNaduMap';
import { LiveMonitoringTab } from './LiveMonitoringTab';
import { TrafficAnalyticsTab } from './TrafficAnalyticsTab';
import { SubscriptionAnalyticsTab } from './SubscriptionAnalyticsTab';
import { StudentAnalyticsTab } from './StudentAnalyticsTab';
import { StudyPerformanceTab } from './StudyPerformanceTab';
import { ReportsTab } from './ReportsTab';
import './AdvancedAnalyticsDashboard.css';

interface AdvancedAnalyticsDashboardProps {
  token: string | null;
  activeTab?: TabKey;
  onTabChange?: (tab: TabKey) => void;
  onOpenNewStudent?: () => void;
  onOpenRestoreStudent?: () => void;
  hideInternalTabs?: boolean;
}

export type TabKey =
  | 'overview'
  | 'geographic'
  | 'live'
  | 'traffic'
  | 'subscriptions'
  | 'students'
  | 'performance'
  | 'reports';

export const AdvancedAnalyticsDashboard: React.FC<AdvancedAnalyticsDashboardProps> = ({
  token,
  activeTab: controlledTab,
  onTabChange,
  onOpenNewStudent,
  onOpenRestoreStudent,
  hideInternalTabs: _hideInternalTabs = false,
}) => {
  const [localTab, setLocalTab] = useState<TabKey>('overview');
  const activeTab = controlledTab || localTab;

  const handleTabSelect = (tab: TabKey) => {
    setLocalTab(tab);
    if (onTabChange) onTabChange(tab);
  };

  const [dateRange, setDateRange] = useState<string>('30d');
  const [districtFilter, setDistrictFilter] = useState<string>('all');
  const [allowAnimations, setAllowAnimations] = useState<boolean>(true);
  const [geoMetric, setGeoMetric] = useState<
    'visitors' | 'students' | 'subscribers' | 'revenue' | 'activeToday'
  >('visitors');
  const [selectedGeoDistrict, setSelectedGeoDistrict] = useState<string | null>(null);

  // Data states
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [lastUpdated, setLastUpdated] = useState<Date>(new Date());

  const [overviewData, setOverviewData] = useState<any>(null);
  const [kpiSummary, setKpiSummary] = useState<any[]>([]);
  const [geographicData, setGeographicData] = useState<any[]>([]);
  const [geographicRanking, setGeographicRanking] = useState<any>(null);
  const [sseStatus, setSseStatus] = useState<'connected' | 'reconnecting' | 'polling'>('polling');
  const [liveData, setLiveData] = useState<any>({
    activeVisitors: 0,
    activeStudents: 0,
    deviceBreakdown: { desktop: 0, mobile: 0, tablet: 0 },
    activityStream: [],
  });
  const [trafficData, setTrafficData] = useState<any>({
    timeseries: [],
    topPages: [],
    devices: [],
    browsers: [],
  });
  const [subscriptionData, setSubscriptionData] = useState<any>({
    plans: [],
    revenueTrend: [],
    recentTransactions: [],
  });
  const [studentsData, setStudentsData] = useState<any>({
    groupBreakdown: [],
    students: [],
  });
  const [performanceData, setPerformanceData] = useState<any>({
    subjects: [],
    mockTests: { totalAttempts: 0, averageScore: 0, passedCount: 0 },
  });
  const [districtsList, setDistrictsList] = useState<string[]>([]);
  const inFlightKeyRef = useRef<string | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const lastSseRefreshRef = useRef<number>(0);
  const quotaBlockedRef = useRef<boolean>(false);

  // Load static Tamil Nadu districts list once (zero DB queries)
  useEffect(() => {
    apiFetch('/api/analytics/districts')
      .then((r) => r.json())
      .then((json) => {
        if (Array.isArray(json?.districts) && json.districts.length > 0) {
          setDistrictsList(json.districts);
        }
      })
      .catch(() => {});
  }, []);

  // Fetch ONLY the active tab's analytics dataset with request deduplication & AbortController
  const fetchAllAnalytics = useCallback(
    async (isSilent = false, forceRefresh = false) => {
      const activeToken =
        token ||
        localStorage.getItem('tnpsc_admin_token') ||
        localStorage.getItem('adminToken') ||
        localStorage.getItem('token') ||
        '';
      if (!activeToken) return;

      const reqKey = `${activeTab}:${dateRange}:${districtFilter}:${forceRefresh ? '1' : '0'}`;
      if (inFlightKeyRef.current === reqKey && !forceRefresh) {
        return; // Deduplicate identical in-flight request
      }

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;
      inFlightKeyRef.current = reqKey;

      if (!isSilent) setIsLoading(true);
      else setIsRefreshing(true);
      if (!isSilent || forceRefresh) setError(null);

      const headers = { Authorization: `Bearer ${activeToken}` };
      const refreshParam = forceRefresh ? '&refresh=1' : '';
      const query = `range=${dateRange}${districtFilter !== 'all' ? `&district=${encodeURIComponent(districtFilter)}` : ''}${refreshParam}`;

      try {
        const fetchJson = async (url: string) => {
          const res = await apiFetch(url, { headers, signal: controller.signal });
          const body = await res.json().catch(() => ({}));
          if (!res.ok) {
            if (res.status === 503 && body?.code === 'DATABASE_QUOTA_EXCEEDED') {
              quotaBlockedRef.current = true;
            }
            const msg = body?.message ? ` — ${body.message}` : '';
            throw new Error(`Failed to load analytics: HTTP ${res.status}${msg}`);
          }
          quotaBlockedRef.current = false;
          return body;
        };

        if (activeTab === 'overview' || activeTab === 'reports') {
          const dOver = await fetchJson(`/api/analytics/overview?${query}`);
          if (dOver.data?.cards) setOverviewData(dOver.data.cards);
          if (dOver.data?.kpiSummary) setKpiSummary(dOver.data.kpiSummary);
        } else if (activeTab === 'geographic') {
          const dGeo = await fetchJson(`/api/analytics/geographic?range=${dateRange}${refreshParam}`);
          if (dGeo.data?.districts) {
            setGeographicData(dGeo.data.districts);
            setDistrictsList(dGeo.data.districts.map((d: any) => d.district));
          }
          if (dGeo.data?.ranking) setGeographicRanking(dGeo.data.ranking);
        } else if (activeTab === 'live') {
          const dLive = await fetchJson(`/api/analytics/live${forceRefresh ? '?refresh=1' : ''}`);
          if (dLive.data) setLiveData(dLive.data);
        } else if (activeTab === 'traffic') {
          const dTraff = await fetchJson(`/api/analytics/traffic?${query}`);
          if (dTraff.data) setTrafficData(dTraff.data);
        } else if (activeTab === 'subscriptions') {
          const dSub = await fetchJson(`/api/analytics/subscriptions?${query}`);
          if (dSub.data) setSubscriptionData(dSub.data);
        } else if (activeTab === 'students') {
          const dStud = await fetchJson(`/api/analytics/students?${query}`);
          if (dStud.data) setStudentsData(dStud.data);
        } else if (activeTab === 'performance') {
          const dPerf = await fetchJson(`/api/analytics/performance?${query}`);
          if (dPerf.data) setPerformanceData(dPerf.data);
        }

        setLastUpdated(new Date());
      } catch (err: any) {
        if (err?.name === 'AbortError') return;
        console.error('[Analytics Load Error]:', err);
        setError(err.message || 'Failed to load platform analytics.');
      } finally {
        if (inFlightKeyRef.current === reqKey) {
          inFlightKeyRef.current = null;
        }
        setIsLoading(false);
        setIsRefreshing(false);
      }
    },
    [token, activeTab, dateRange, districtFilter]
  );

  // Load active tab dataset on mount or filter/tab change
  useEffect(() => {
    void fetchAllAnalytics();
    return () => {
      abortControllerRef.current?.abort();
    };
  }, [fetchAllAnalytics]);

  // Real-Time SSE subscription (throttled to at most once every 30s to prevent DB query storms)
  useEffect(() => {
    const activeToken =
      token ||
      localStorage.getItem('tnpsc_admin_token') ||
      localStorage.getItem('adminToken') ||
      localStorage.getItem('token') ||
      '';
    if (!activeToken || typeof EventSource === 'undefined') {
      setSseStatus('polling');
      return;
    }

    let es: EventSource | null = null;
    let reconnectTimer: number | null = null;
    let closed = false;

    const refreshActiveTabData = async () => {
      if (quotaBlockedRef.current || document.visibilityState !== 'visible') return;
      const now = Date.now();
      if (now - lastSseRefreshRef.current < 30_000) return;
      lastSseRefreshRef.current = now;
      await fetchAllAnalytics(true, false);
    };

    const connect = () => {
      if (closed) return;
      try {
        const streamUrl = `/api/analytics/stream?token=${encodeURIComponent(activeToken)}&range=${encodeURIComponent(dateRange)}`;
        es = new EventSource(streamUrl);
        es.addEventListener('connected', () => {
          setSseStatus('connected');
        });
        es.addEventListener('metrics_updated', () => {
          void refreshActiveTabData();
        });
        es.onerror = () => {
          es?.close();
          if (closed) return;
          setSseStatus('reconnecting');
          reconnectTimer = window.setTimeout(connect, 15000);
        };
      } catch {
        setSseStatus('polling');
      }
    };

    connect();
    return () => {
      closed = true;
      es?.close();
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
    };
  }, [token, dateRange, fetchAllAnalytics]);

  // Lightweight polling ONLY when actively viewing the Live tab (and paused if Neon quota is blocked)
  useEffect(() => {
    if (activeTab !== 'live') return;
    const activeToken =
      token ||
      localStorage.getItem('tnpsc_admin_token') ||
      localStorage.getItem('adminToken') ||
      localStorage.getItem('token') ||
      '';
    const timer = setInterval(() => {
      if (activeToken && document.visibilityState === 'visible' && !quotaBlockedRef.current) {
        apiFetch('/api/analytics/live', { headers: { Authorization: `Bearer ${activeToken}` } })
          .then(async (r) => {
            const json = await r.json().catch(() => ({}));
            if (r.status === 503 && json?.code === 'DATABASE_QUOTA_EXCEEDED') {
              quotaBlockedRef.current = true;
              return;
            }
            if (r.ok && json.data) setLiveData(json.data);
          })
          .catch(() => {});
      }
    }, 20000);

    return () => clearInterval(timer);
  }, [token, activeTab]);

  return (
    <div className="advanced-saas-dashboard-root">
      {/* Top Global Control Toolbar */}
      <div className="dashboard-global-toolbar glass">
        <div className="toolbar-left">
          <div className="brand-logo-pill" title={`Stream status: ${sseStatus}`}>
            <span
              className="live-dot-pulse"
              style={{
                background:
                  sseStatus === 'connected'
                    ? '#10b981'
                    : sseStatus === 'reconnecting'
                      ? '#f59e0b'
                      : '#38bdf8',
              }}
            />
            <span className="brand-pill-text">
              {sseStatus === 'connected'
                ? 'Live SSE Connected'
                : sseStatus === 'reconnecting'
                  ? 'Reconnecting...'
                  : 'Polling Sync'}
            </span>
          </div>

          <div className="last-sync-badge">
            <Clock size={13} />
            <span>Updated {lastUpdated.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}</span>
          </div>
        </div>

        <div className="toolbar-controls-cluster">
          {/* Global Date Range Filter */}
          <div className="control-group">
            <Calendar size={14} className="control-icon" />
            <select
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value)}
              className="toolbar-select"
              aria-label="Filter Date Range"
            >
              <option value="today">Today</option>
              <option value="7d">Last 7 Days</option>
              <option value="30d">Last 30 Days</option>
              <option value="90d">Last 90 Days</option>
              <option value="all">All Time</option>
            </select>
          </div>

          {/* District Filter Dropdown */}
          <div className="control-group">
            <Filter size={14} className="control-icon" />
            <select
              value={districtFilter}
              onChange={(e) => {
                setDistrictFilter(e.target.value);
                if (e.target.value !== 'all') setSelectedGeoDistrict(e.target.value);
              }}
              className="toolbar-select"
              aria-label="Filter Tamil Nadu District"
            >
              <option value="all">All Tamil Nadu (38 Districts)</option>
              {districtsList.map((dist) => (
                <option key={dist} value={dist}>
                  {dist}
                </option>
              ))}
            </select>
          </div>

          {/* Animation Toggle */}
          <button
            type="button"
            className={`toolbar-btn-toggle ${allowAnimations ? 'active' : ''}`}
            onClick={() => setAllowAnimations(!allowAnimations)}
            title={allowAnimations ? 'Disable Chart Animations' : 'Enable Chart Animations'}
          >
            {allowAnimations ? <Zap size={14} /> : <ZapOff size={14} />}
            <span>{allowAnimations ? 'Animations On' : 'Animations Off'}</span>
          </button>

          {/* Refresh Button */}
          <button
            type="button"
            className={`toolbar-refresh-btn ${isRefreshing ? 'spin' : ''}`}
            onClick={() => fetchAllAnalytics(true, true)}
            title="Refresh All Analytics Datasets"
          >
            <RefreshCw size={14} />
            <span>Refresh</span>
          </button>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="analytics-error-banner glass">
          <AlertCircle size={18} className="error-icon" />
          <div className="error-text-wrap">
            <strong>Unable to load complete analytics:</strong> {error}
          </div>
          <button type="button" onClick={() => fetchAllAnalytics(false, true)} className="error-retry-btn">
            Retry
          </button>
        </div>
      )}

      {/* Loading Skeleton */}
      {isLoading ? (
        <div className="analytics-loading-screen glass">
          <div className="loading-spinner-ring" />
          <h4 className="loading-title">Aggregating Enterprise Analytics...</h4>
          <p className="loading-subtitle">Querying database aggregations across Tamil Nadu districts</p>
        </div>
      ) : (
        /* Tab Views */
        <div className="dashboard-tab-viewport">
          {activeTab === 'overview' && overviewData && (
            <AnalyticsOverviewTab
              cards={overviewData}
              kpiSummary={kpiSummary}
              trafficTimeseries={trafficData.timeseries}
              revenueTrend={subscriptionData.revenueTrend}
              groupBreakdown={studentsData.groupBreakdown}
              subscriptionDistribution={subscriptionData.distribution}
              subscriptionSummary={subscriptionData.summary}
              performanceSummary={performanceData.performanceSummary}
              mockTests={performanceData.mockTests}
              onNavigateTab={(tab) => handleTabSelect(tab as TabKey)}
              onOpenNewStudent={onOpenNewStudent}
              onOpenRestoreStudent={onOpenRestoreStudent}
              allowAnimations={allowAnimations}
            />
          )}

          {activeTab === 'geographic' && (
            <TamilNaduMap
              districtsData={geographicData}
              ranking={geographicRanking}
              sseStatus={sseStatus}
              lastUpdated={lastUpdated}
              activeMetric={geoMetric}
              onMetricChange={setGeoMetric}
              selectedDistrict={selectedGeoDistrict}
              onSelectDistrict={setSelectedGeoDistrict}
              allowReducedMotion={!allowAnimations}
            />
          )}

          {activeTab === 'live' && (
            <LiveMonitoringTab
              liveData={liveData}
              onRefresh={() => fetchAllAnalytics(true, true)}
              isRefreshing={isRefreshing}
            />
          )}

          {activeTab === 'traffic' && (
            <TrafficAnalyticsTab trafficData={trafficData} allowAnimations={allowAnimations} />
          )}

          {activeTab === 'subscriptions' && (
            <SubscriptionAnalyticsTab
              subscriptionData={subscriptionData}
              allowAnimations={allowAnimations}
            />
          )}

          {activeTab === 'students' && (
            <StudentAnalyticsTab studentsData={studentsData} allowAnimations={allowAnimations} />
          )}

          {activeTab === 'performance' && (
            <StudyPerformanceTab
              performanceData={performanceData}
              allowAnimations={allowAnimations}
            />
          )}

          {activeTab === 'reports' && overviewData && (
            <ReportsTab
              overviewCards={overviewData}
              geographicData={geographicData}
              activeRange={dateRange}
            />
          )}
        </div>
      )}
    </div>
  );
};
