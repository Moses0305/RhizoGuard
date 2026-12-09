import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Camera,
  Moon,
  Sliders,
  Sprout,
  Sun,
} from 'lucide-react';
import { AlertDrawer } from './components/AlertDrawer';
import { AlertsLogView } from './components/AlertsLogView';
import { HardwareConsoleView } from './components/HardwareConsoleView';
import { OverviewDashboard } from './components/OverviewDashboard';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { ToastContainer } from './components/ToastContainer';
import { VisionMonitorView } from './components/VisionMonitorView';
import {
  type DashboardViewMode,
  dispatchLguWebhookNotification,
  fetchSupabaseTelemetry,
  isSupabaseConfigured,
  loadInitialState,
  loadThemePreference,
  loadViewModePreference,
  persistAlerts,
  persistCalibration,
  persistCaptures,
  persistCloudConfig,
  persistReadings,
  persistThresholds,
  processIngestionPacket,
  resetAllDemoData,
  saveThemePreference,
  saveViewModePreference,
} from './services/dataService';
import { syncTelemetryToServer } from './services/aiClient';
import type {
  ActiveTab,
  AlertThresholds,
  CalibrationConfig,
  CloudIntegrationConfig,
  IncidentAlert,
  IngestionPayload,
  SensorReading,
  ToastNotification,
  VerificationStatus,
  VisionCapture,
} from './types/telemetry';
import { applyCalibration } from './utils/telemetryLogic';

const NAV_ITEMS: Array<{
  id: ActiveTab;
  label: string;
  mobileLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'overview', label: 'Sanctuary Home', mobileLabel: 'Home', icon: Sprout },
  { id: 'vision', label: 'Camera & Sightings', mobileLabel: 'Camera', icon: Camera },
  { id: 'alerts', label: 'Alerts & Reports', mobileLabel: 'Alerts', icon: Bell },
  { id: 'console', label: 'Device & Setup', mobileLabel: 'Setup', icon: Sliders },
];

export default function App() {
  const [initialState] = useState(() => loadInitialState());
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadThemePreference());
  const [viewMode, setViewMode] = useState<DashboardViewMode>(() => loadViewModePreference());
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');

  const [readings, setReadings] = useState<SensorReading[]>(initialState.readings);
  const [captures, setCaptures] = useState<VisionCapture[]>(initialState.captures);
  const [alerts, setAlerts] = useState<IncidentAlert[]>(initialState.alerts);
  const [calibration, setCalibration] = useState<CalibrationConfig>(initialState.calibration);
  const [thresholds, setThresholds] = useState<AlertThresholds>(initialState.thresholds);
  const [cloudConfig, setCloudConfig] = useState<CloudIntegrationConfig>(initialState.cloudConfig);

  const [selectedCapture, setSelectedCapture] = useState<VisionCapture | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);

  // Sync theme class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    saveThemePreference(theme);
  }, [theme]);

  useEffect(() => {
    saveViewModePreference(viewMode);
  }, [viewMode]);

  // Keep server-side AI & MCP store synchronized with active dashboard state
  useEffect(() => {
    void syncTelemetryToServer({
      readings,
      captures,
      alerts,
      calibration,
      thresholds,
    });
  }, [readings, captures, alerts, calibration, thresholds]);

  const addToast = useCallback(
    (severity: ToastNotification['severity'], title: string, message: string) => {
      const id = `toast-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
      setToasts((prev) => [
        { id, severity, title, message, timestamp: new Date().toISOString() },
        ...prev.slice(0, 3),
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 6500);
    },
    []
  );

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const handleUpdateCalibration = useCallback(
    (next: CalibrationConfig) => {
      setCalibration(next);
      persistCalibration(next);
      setReadings((prev) => {
        const recalculated = prev.map((r) => ({
          ...r,
          calibrated: applyCalibration(r.raw, next),
          calibration_applied: { ...next },
        }));
        persistReadings(recalculated);
        return recalculated;
      });
    },
    []
  );

  const handleUpdateThresholds = useCallback((next: AlertThresholds) => {
    setThresholds(next);
    persistThresholds(next);
  }, []);

  const handleUpdateCloudConfig = useCallback((next: CloudIntegrationConfig) => {
    setCloudConfig(next);
    persistCloudConfig(next);
  }, []);

  const handleInjectPayload = useCallback(
    async (payload: IngestionPayload) => {
      const { reading, capture, newAlerts } = await processIngestionPacket(
        payload,
        calibration,
        thresholds,
        cloudConfig
      );

      setReadings((prev) => {
        const next = [...prev.slice(-95), reading];
        persistReadings(next);
        return next;
      });

      if (capture) {
        setCaptures((prev) => {
          const next = [capture, ...prev];
          persistCaptures(next);
          return next;
        });
      }

      if (newAlerts.length > 0) {
        setAlerts((prev) => {
          const next = [...newAlerts, ...prev];
          persistAlerts(next);
          return next;
        });
        for (const alert of newAlerts) {
          addToast(alert.severity, alert.title, alert.description);
        }
      } else {
        addToast(
          'success',
          'Telemetry Packet Ingested',
          `pH ${reading.calibrated.ph.toFixed(2)} · Salinity ${reading.calibrated.salinity_ppt.toFixed(1)} ppt · Tide ${reading.calibrated.water_level_cm.toFixed(1)} cm`
        );
      }
    },
    [calibration, thresholds, cloudConfig, addToast]
  );

  const handleAcknowledgeAlert = useCallback((alertId: string) => {
    setAlerts((prev) => {
      const next = prev.map((a) => (a.id === alertId ? { ...a, acknowledged: true } : a));
      persistAlerts(next);
      return next;
    });
  }, []);

  const handleDispatchNotification = useCallback(
    async (alertId: string) => {
      const target = alerts.find((a) => a.id === alertId);
      if (!target) return;
      const record = await dispatchLguWebhookNotification(target, cloudConfig);
      setAlerts((prev) => {
        const next = prev.map((a) =>
          a.id === alertId
            ? { ...a, notifications: [record, ...a.notifications] }
            : a
        );
        persistAlerts(next);
        return next;
      });
      addToast(
        'info',
        'LGU Alert Dispatched',
        `${record.channel} delivered to ${record.recipient} in ${record.latency_ms} ms.`
      );
    },
    [alerts, cloudConfig, addToast]
  );

  const handleMarkNotificationAcknowledged = useCallback(
    (alertId: string, notificationId: string) => {
      setAlerts((prev) => {
        const next = prev.map((a) =>
          a.id === alertId
            ? {
                ...a,
                acknowledged: true,
                notifications: a.notifications.map((n) =>
                  n.id === notificationId ? { ...n, status: 'Acknowledged' as const } : n
                ),
              }
            : a
        );
        persistAlerts(next);
        return next;
      });
    },
    []
  );

  const handleUpdateVerification = useCallback(
    (captureId: string, status: VerificationStatus, notes?: string) => {
      setCaptures((prev) => {
        const next = prev.map((c) =>
          c.id === captureId
            ? { ...c, verification_status: status, verification_notes: notes ?? c.verification_notes }
            : c
        );
        persistCaptures(next);
        return next;
      });

      setSelectedCapture((prev) =>
        prev && prev.id === captureId
          ? { ...prev, verification_status: status, verification_notes: notes ?? prev.verification_notes }
          : prev
      );

      setAlerts((prev) => {
        const next = prev.map((a) =>
          a.capture_id === captureId
            ? {
                ...a,
                verification_status: status,
                acknowledged: status !== 'Unverified' ? true : a.acknowledged,
              }
            : a
        );
        persistAlerts(next);
        return next;
      });

      addToast('success', 'LGU Evaluation Recorded', `Capture marked as ${status}.`);
    },
    [addToast]
  );

  const handleSyncSupabase = useCallback(async () => {
    if (!isSupabaseConfigured(cloudConfig)) {
      addToast(
        'warning',
        'Supabase Not Configured',
        'Enter a valid Supabase Project URL and Anon Key first.'
      );
      return;
    }
    const result = await fetchSupabaseTelemetry(cloudConfig);
    if (!result.ok) {
      addToast('critical', 'Supabase Sync Error', result.error ?? 'Failed to fetch live telemetry.');
      return;
    }
    if (result.readings) {
      setReadings(result.readings);
      persistReadings(result.readings);
    }
    if (result.captures) {
      setCaptures(result.captures);
      persistCaptures(result.captures);
    }
    if (result.alerts) {
      setAlerts(result.alerts);
      persistAlerts(result.alerts);
    }
    addToast('success', 'Supabase Telemetry Synced', 'Pulled latest coastal records from cloud database.');
  }, [cloudConfig, addToast]);

  const handleResetDemoData = useCallback(() => {
    const fresh = resetAllDemoData();
    setReadings(fresh.readings);
    setCaptures(fresh.captures);
    setAlerts(fresh.alerts);
    setCalibration(fresh.calibration);
    setThresholds(fresh.thresholds);
    setCloudConfig(fresh.cloudConfig);
    addToast('info', 'Baseline Telemetry Restored', '24-hour coastal dataset and defaults reset.');
  }, [addToast]);

  const inspectCaptureById = useCallback(
    (captureId: string) => {
      const found = captures.find((c) => c.id === captureId);
      if (found) {
        setSelectedCapture(found);
        setActiveTab('vision');
      }
    },
    [captures]
  );

  const unacknowledgedCount = useMemo(
    () => alerts.filter((a) => !a.acknowledged).length,
    [alerts]
  );

  return (
    <div className="min-h-screen flex coastal-canvas text-slate-900 dark:text-slate-100">
      {/* Desktop Sidebar */}
      <aside className="hidden md:flex md:w-64 lg:w-72 md:flex-col md:fixed md:inset-y-0 border-r border-emerald-900/10 dark:border-teal-400/15 bg-white/90 dark:bg-[#081A20]/95 backdrop-blur-md z-30 no-print">
        <div className="flex items-center gap-3 px-6 py-5 border-b border-emerald-900/10 dark:border-teal-400/15">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-600 to-teal-700 text-white shadow-sm shrink-0">
            <Sprout className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-lg font-bold tracking-tight text-slate-900 dark:text-white truncate">
              RhizoGuard
            </h1>
            <p className="text-[11px] text-emerald-700 dark:text-teal-300/80 font-medium truncate">
              {viewMode === 'engineer' ? 'AI Coastal Telemetry' : 'Mangrove Caretaker Hub'}
            </p>
          </div>
        </div>

        <nav className="flex-1 px-4 py-5 space-y-1.5" aria-label="Primary Navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between gap-3 rounded-xl px-3.5 py-2.5 text-sm font-medium transition-all whitespace-nowrap ${
                  active
                    ? 'bg-emerald-700 dark:bg-emerald-600 text-white shadow-sm'
                    : 'text-slate-700 dark:text-slate-300 hover:bg-emerald-50/90 dark:hover:bg-teal-950/60'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className="h-4 w-4 shrink-0" />
                  <span>{item.label}</span>
                </span>
                {item.id === 'alerts' && unacknowledgedCount > 0 && (
                  <span
                    className={`font-mono text-xs px-1.5 py-0.5 rounded-md ${
                      active ? 'bg-white/20 text-white' : 'bg-red-500/15 text-red-600 dark:text-red-400'
                    }`}
                  >
                    {unacknowledgedCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-emerald-900/10 dark:border-teal-400/15 space-y-3">
          <PWAInstallButton />
          <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
            <p className="font-medium text-slate-700 dark:text-slate-300">
              AI-Assisted Mangrove Health &amp; Coastal Telemetry Platform
            </p>
            <p className="mt-0.5 italic text-emerald-700 dark:text-emerald-300/80">
              Site: Tawsan Mangrove Forest Ecopark
            </p>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 md:pl-64 lg:pl-72 flex flex-col min-w-0">
        {/* Top Utility Header */}
        <header className="sticky top-0 z-20 flex items-center justify-between gap-2 sm:gap-4 border-b border-emerald-900/10 dark:border-teal-400/15 bg-white/85 dark:bg-[#07171C]/90 backdrop-blur-md px-3 sm:px-6 h-14 sm:h-16 no-print">
          <div className="flex items-center gap-2 min-w-0">
            <div className="md:hidden flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-600 to-teal-700 text-white shrink-0">
              <Sprout className="h-4 w-4" />
            </div>
            <span className="md:hidden font-display text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              RhizoGuard
            </span>
            <span className="hidden md:inline font-display text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
              {NAV_ITEMS.find((n) => n.id === activeTab)?.label}
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Field View vs Engineer View Segmented Toggle */}
            <div
              role="group"
              aria-label="Dashboard detail view mode"
              className="inline-flex items-center rounded-xl border border-emerald-900/15 dark:border-teal-400/20 bg-emerald-950/[0.04] dark:bg-[#0B2027] p-0.5"
            >
              <button
                type="button"
                aria-pressed={viewMode === 'field'}
                onClick={() => setViewMode('field')}
                className={`rounded-lg px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap min-h-[32px] ${
                  viewMode === 'field'
                    ? 'bg-emerald-700 dark:bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="sm:hidden">Field</span>
                <span className="hidden sm:inline">Field View</span>
              </button>
              <button
                type="button"
                aria-pressed={viewMode === 'engineer'}
                onClick={() => setViewMode('engineer')}
                className={`rounded-lg px-2 sm:px-2.5 py-1.5 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap min-h-[32px] ${
                  viewMode === 'engineer'
                    ? 'bg-slate-900 dark:bg-teal-500/25 text-white dark:text-teal-200 shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="sm:hidden">Eng</span>
                <span className="hidden sm:inline">Engineer View</span>
              </button>
            </div>

            <button
              type="button"
              onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to Sunlit Estuary Daylight Mode' : 'Switch to Mangrove Canopy Night Mode'}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-900/15 dark:border-teal-400/25 bg-white dark:bg-[#0E262E] px-2.5 sm:px-3 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-emerald-50 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap min-h-[38px]"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-4 w-4 text-amber-400 shrink-0" />
                  <span className="hidden lg:inline">Daylight Mode</span>
                </>
              ) : (
                <>
                  <Moon className="h-4 w-4 text-emerald-800 shrink-0" />
                  <span className="hidden lg:inline">Canopy Night</span>
                </>
              )}
            </button>

            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label={`Open Alerts Drawer (${unacknowledgedCount} unacknowledged)`}
              className="relative inline-flex items-center gap-1.5 rounded-xl bg-emerald-800 dark:bg-emerald-600 px-2.5 sm:px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 dark:hover:bg-emerald-500 transition-colors whitespace-nowrap min-h-[38px]"
            >
              <Bell className="h-4 w-4 shrink-0" />
              <span className="hidden sm:inline">Alerts</span>
              <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-white/15">
                {unacknowledgedCount}
              </span>
            </button>
          </div>
        </header>

        {/* Active View Viewport */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 pb-24 md:pb-10 max-w-7xl w-full mx-auto">
          {activeTab === 'overview' && (
            <OverviewDashboard
              readings={readings}
              latestCapture={captures[0]}
              alerts={alerts}
              calibration={calibration}
              thresholds={thresholds}
              cloudConfig={cloudConfig}
              viewMode={viewMode}
              onInspectCapture={(cap) => {
                setSelectedCapture(cap);
                setActiveTab('vision');
              }}
              onNavigateToVision={() => setActiveTab('vision')}
              onNavigateToAlerts={() => setActiveTab('alerts')}
              onNavigateToSimulator={() => setActiveTab('console')}
            />
          )}

          {activeTab === 'vision' && (
            <VisionMonitorView
              captures={captures}
              selectedCapture={selectedCapture}
              viewMode={viewMode}
              onSelectCapture={setSelectedCapture}
              onUpdateVerification={handleUpdateVerification}
            />
          )}

          {activeTab === 'alerts' && (
            <AlertsLogView
              readings={readings}
              captures={captures}
              alerts={alerts}
              viewMode={viewMode}
              onAcknowledgeAlert={handleAcknowledgeAlert}
              onDispatchNotification={(id) => void handleDispatchNotification(id)}
              onMarkNotificationAcknowledged={handleMarkNotificationAcknowledged}
              onInspectCapture={inspectCaptureById}
              onNotifyToast={(title, msg) => addToast('success', title, msg)}
            />
          )}

          {activeTab === 'console' && (
            <HardwareConsoleView
              calibration={calibration}
              thresholds={thresholds}
              cloudConfig={cloudConfig}
              viewMode={viewMode}
              onUpdateCalibration={handleUpdateCalibration}
              onUpdateThresholds={handleUpdateThresholds}
              onUpdateCloudConfig={handleUpdateCloudConfig}
              onInjectPayload={handleInjectPayload}
              onSyncSupabase={handleSyncSupabase}
              onResetDemoData={handleResetDemoData}
              onNotifyToast={(title, msg) => addToast('info', title, msg)}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (<= 15% sticky height cap) */}
      <nav
        aria-label="Mobile Navigation"
        className="md:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-emerald-900/10 dark:border-teal-400/15 bg-white/95 dark:bg-[#081A20]/95 backdrop-blur-md grid grid-cols-4 h-16 no-print"
      >
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`relative flex flex-col items-center justify-center gap-1 min-h-[44px] text-[11px] font-semibold transition-colors ${
                active
                  ? 'text-emerald-700 dark:text-emerald-400'
                  : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Icon className="h-5 w-5" />
              <span>{item.mobileLabel}</span>
              {item.id === 'alerts' && unacknowledgedCount > 0 && (
                <span className="absolute top-1.5 right-4 h-2 w-2 rounded-full bg-red-500" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Overlays */}
      <AlertDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        alerts={alerts}
        onAcknowledgeAlert={handleAcknowledgeAlert}
        onDispatchNotification={(id) => void handleDispatchNotification(id)}
        onInspectCapture={inspectCaptureById}
        onNavigateToAlertsPage={() => setActiveTab('alerts')}
      />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      <OfflineIndicator />
    </div>
  );
}
