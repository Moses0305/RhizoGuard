import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Bell,
  Camera,
  LogOut,
  Moon,
  Shield,
  Sliders,
  Sprout,
  Sun,
} from 'lucide-react';
import { AlertDrawer } from './components/AlertDrawer';
import { AlertsLogView } from './components/AlertsLogView';
import { HardwareConsoleView } from './components/HardwareConsoleView';
import { LoginScreen } from './components/LoginScreen';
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
  persistAuditLogs,
  persistCalibration,
  persistCaptures,
  persistCloudConfig,
  persistDeviceStatus,
  persistReadings,
  persistThresholds,
  processIngestionPacket,
  resetAllDemoData,
  saveThemePreference,
  saveUserRolePreference,
  saveViewModePreference,
} from './services/dataService';
import {
  acknowledgeAlertOnServer,
  fetchTelemetryState,
  logoutSession,
  saveThresholdsToServer,
  sendServerHeartbeat,
  setAuthToken,
  subscribeTelemetryStream,
  syncTelemetryToServer,
  triggerServerDeviceOffline,
  verifyCaptureOnServer,
} from './services/aiClient';
import type {
  ActiveTab,
  AlertThresholds,
  AuditLogEntry,
  AuthSessionInfo,
  CalibrationConfig,
  CloudIntegrationConfig,
  IncidentAlert,
  IngestionPayload,
  SensorReading,
  StationDeviceStatus,
  ToastNotification,
  UserRole,
  VerificationStatus,
  VisionCapture,
} from './types/telemetry';
import {
  applyCalibration,
  formatHealthStatusLabel,
  shouldDebounceAlert,
} from './utils/telemetryLogic';

interface RoleNavItem {
  id: ActiveTab;
  label: string;
  mobileLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}

function getNavItemsForRole(role: UserRole): RoleNavItem[] {
  if (role === 'PERSONNEL') {
    return [
      { id: 'overview', label: 'Sanctuary Home', mobileLabel: 'Home', icon: Sprout },
      { id: 'vision', label: 'Camera & Sightings', mobileLabel: 'Camera', icon: Camera },
      { id: 'alerts', label: 'Alerts & Reports', mobileLabel: 'Alerts', icon: Bell },
    ];
  }
  return [
    { id: 'overview', label: 'Sanctuary Home', mobileLabel: 'Home', icon: Sprout },
    { id: 'vision', label: 'Camera & Sightings', mobileLabel: 'Camera', icon: Camera },
    { id: 'alerts', label: 'Alerts & Reports', mobileLabel: 'Alerts', icon: Bell },
    { id: 'console', label: 'Device & Setup', mobileLabel: 'Setup', icon: Sliders },
  ];
}

function getRoleMeta(role: UserRole): {
  badgeLabel: string;
  hubSubtitle: string;
  badgeClass: string;
} {
  if (role === 'ADMIN') {
    return {
      badgeLabel: 'Admin',
      hubSubtitle: 'Command & Telemetry Hub',
      badgeClass:
        'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border-emerald-500/30',
    };
  }
  return {
    badgeLabel: 'Ranger',
    hubSubtitle: 'Patrol & Verification Hub',
    badgeClass: 'bg-teal-500/15 text-teal-800 dark:text-teal-200 border-teal-500/30',
  };
}

export default function App() {
  const [initialState] = useState(() => loadInitialState());
  const [theme, setTheme] = useState<'dark' | 'light'>(() => loadThemePreference());
  const [session, setSession] = useState<AuthSessionInfo | null>(null);
  const [viewMode, setViewMode] = useState<DashboardViewMode>(() => loadViewModePreference());
  const [activeTab, setActiveTab] = useState<ActiveTab>('overview');

  const [readings, setReadings] = useState<SensorReading[]>(initialState.readings);
  const [captures, setCaptures] = useState<VisionCapture[]>(initialState.captures);
  const [alerts, setAlerts] = useState<IncidentAlert[]>(initialState.alerts);
  const [calibration, setCalibration] = useState<CalibrationConfig>(initialState.calibration);
  const [thresholds, setThresholds] = useState<AlertThresholds>(initialState.thresholds);
  const [cloudConfig, setCloudConfig] = useState<CloudIntegrationConfig>(initialState.cloudConfig);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>(initialState.auditLogs);
  const [deviceStatus, setDeviceStatus] = useState<StationDeviceStatus>(initialState.deviceStatus);

  const [selectedCapture, setSelectedCapture] = useState<VisionCapture | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const [sseConnected, setSseConnected] = useState(false);

  const userRole: UserRole = session?.role ?? 'PERSONNEL';
  const effectiveViewMode: DashboardViewMode = viewMode;
  const visibleNavItems = useMemo(() => getNavItemsForRole(userRole), [userRole]);
  const roleMeta = useMemo(() => getRoleMeta(userRole), [userRole]);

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

  useEffect(() => {
    if (session) {
      saveUserRolePreference(session.role);
    }
  }, [session]);

  const pullServerState = useCallback(async () => {
    const data = await fetchTelemetryState();
    if (!data || !data.ok) return;
    if (Array.isArray(data.readings)) {
      setReadings(data.readings);
      persistReadings(data.readings);
    }
    if (Array.isArray(data.captures)) {
      setCaptures(data.captures);
      persistCaptures(data.captures);
    }
    if (Array.isArray(data.alerts)) {
      setAlerts(data.alerts);
      persistAlerts(data.alerts);
    }
    if (Array.isArray(data.auditLogs)) {
      setAuditLogs(data.auditLogs);
      persistAuditLogs(data.auditLogs);
    }
    if (data.deviceStatus) {
      setDeviceStatus(data.deviceStatus);
      persistDeviceStatus(data.deviceStatus);
    }
  }, []);

  // Keep server-side AI & MCP store synchronized when Admin session is active
  useEffect(() => {
    if (session?.role !== 'ADMIN') return;
    void syncTelemetryToServer({
      readings,
      captures,
      alerts,
      calibration,
      thresholds,
      auditLogs,
      deviceStatus,
    });
  }, [session?.role, readings, captures, alerts, calibration, thresholds, auditLogs, deviceStatus]);

  // Live Server-Sent Events (SSE) subscription when authenticated + 20s serverless poll fallback
  useEffect(() => {
    if (!session) return;
    const unsubscribe = subscribeTelemetryStream((evt) => {
      if (evt === 'connected') {
        setSseConnected(true);
        return;
      }
      if (
        evt === 'readings_ingested' ||
        evt === 'telemetry_ingested' ||
        evt === 'device_heartbeat' ||
        evt === 'device_offline' ||
        evt === 'capture_uploaded' ||
        evt === 'capture_updated' ||
        evt === 'capture_deleted' ||
        evt === 'capture_verified' ||
        evt === 'alert_created' ||
        evt === 'alert_acknowledged' ||
        evt === 'thresholds_updated' ||
        evt === 'audit_updated'
      ) {
        void pullServerState();
      }
    });
    const fallbackTimer = window.setInterval(() => {
      void pullServerState();
    }, 20000);
    return () => {
      unsubscribe();
      window.clearInterval(fallbackTimer);
    };
  }, [session, pullServerState]);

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

  const handleAuthenticated = useCallback(
    (nextSession: AuthSessionInfo) => {
      setAuthToken(nextSession.token);
      setSession(nextSession);
      setSelectedCapture(null);
      setDrawerOpen(false);
      setActiveTab(nextSession.landingTab);
      void pullServerState();
      addToast(
        'success',
        `Signed in as ${getRoleMeta(nextSession.role).badgeLabel}`,
        nextSession.role === 'PERSONNEL'
          ? `Routed directly to Patrol Queue (${nextSession.displayName}).`
          : `Welcome, ${nextSession.displayName}.`
      );
    },
    [addToast, pullServerState]
  );

  const handleSignOut = useCallback(() => {
    void logoutSession().finally(() => {
      setAuthToken(null);
      setSession(null);
      setDrawerOpen(false);
      setSelectedCapture(null);
      setSseConnected(false);
      setActiveTab('overview');
    });
  }, []);

  const handleUploadedCapture = useCallback(
    (capture: VisionCapture, updatedLogs?: AuditLogEntry[], newAlert?: IncidentAlert) => {
      setCaptures((prev) => {
        const next = [capture, ...prev.filter((c) => c.id !== capture.id)];
        persistCaptures(next);
        return next;
      });
      if (newAlert) {
        setAlerts((prev) => {
          const next = [newAlert, ...prev.filter((a) => a.id !== newAlert.id)];
          persistAlerts(next);
          return next;
        });
      }
      if (Array.isArray(updatedLogs)) {
        setAuditLogs(updatedLogs);
        persistAuditLogs(updatedLogs);
      }
      const confPct = Math.round(capture.confidence * 100);
      const isUnhealthy = capture.plant_condition === 'UNHEALTHY';
      const statusText = formatHealthStatusLabel(capture.mangrove_status);
      addToast(
        isUnhealthy ? 'info' : 'success',
        isUnhealthy
          ? `AI Predicted: Unhealthy — ${statusText} (${confPct}%)`
          : `AI Predicted: Healthy (${confPct}%)`,
        isUnhealthy
          ? 'Structured assessment & AI care tips generated (status: Unverified for ranger review).'
          : 'Healthy Rhizophora indicators logged (status: Unverified for ranger review).'
      );
    },
    [addToast]
  );

  const handleUpdateCapture = useCallback(
    (capture: VisionCapture, updatedLogs?: AuditLogEntry[]) => {
      setCaptures((prev) => {
        const next = prev.map((c) => (c.id === capture.id ? capture : c));
        persistCaptures(next);
        return next;
      });
      setSelectedCapture((prev) => (prev && prev.id === capture.id ? capture : prev));
      if (Array.isArray(updatedLogs)) {
        setAuditLogs(updatedLogs);
        persistAuditLogs(updatedLogs);
      }
      addToast(
        'success',
        'Mangrove Photo Updated',
        capture.plant_condition === 'UNHEALTHY'
          ? 'Photo details updated and AI care tips refreshed.'
          : 'Photo details and conservation baseline saved.'
      );
    },
    [addToast]
  );

  const handleDeleteCapture = useCallback(
    (captureId: string, updatedLogs?: AuditLogEntry[]) => {
      setCaptures((prev) => {
        const next = prev.filter((c) => c.id !== captureId);
        persistCaptures(next);
        return next;
      });
      setAlerts((prev) => {
        const next = prev.filter((a) => a.capture_id !== captureId);
        persistAlerts(next);
        return next;
      });
      setSelectedCapture((prev) => (prev && prev.id === captureId ? null : prev));
      if (Array.isArray(updatedLogs)) {
        setAuditLogs(updatedLogs);
        persistAuditLogs(updatedLogs);
      }
      addToast('info', 'Mangrove Photo Removed', `Removed photo record ${captureId}.`);
    },
    [addToast]
  );

  const appendAudit = useCallback(
    (action: string, target: string, details: string) => {
      const entry: AuditLogEntry = {
        id: `aud-${Date.now()}-${Math.floor(Math.random() * 1000)}`,
        timestamp: new Date().toISOString(),
        actor_role: userRole,
        action,
        target,
        details,
      };
      setAuditLogs((prev) => {
        const next = [entry, ...prev.slice(0, 119)];
        persistAuditLogs(next);
        return next;
      });
    },
    [userRole]
  );

  const handleUpdateCalibration = useCallback(
    (next: CalibrationConfig) => {
      if (userRole !== 'ADMIN') {
        addToast('warning', 'Admin Permission Required', 'Sign in as Admin to change calibration.');
        return;
      }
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
      appendAudit(
        'UPDATE_CALIBRATION',
        'RHIZO-STN-01',
        `Updated probe offsets (pH ${next.ph_offset >= 0 ? '+' : ''}${next.ph_offset}, Sal ${next.salinity_offset_ppt >= 0 ? '+' : ''}${next.salinity_offset_ppt} ppt).`
      );
    },
    [userRole, addToast, appendAudit]
  );

  const handleUpdateThresholds = useCallback(
    (next: AlertThresholds) => {
      if (userRole !== 'ADMIN') {
        addToast('warning', 'Admin Permission Required', 'Sign in as Admin to edit thresholds.');
        return;
      }
      const enriched: AlertThresholds = {
        ph: { ...next.ph, updated_by: userRole },
        salinity_ppt: { ...next.salinity_ppt, updated_by: userRole },
        water_temp_c: { ...next.water_temp_c, updated_by: userRole },
        water_level_cm: { ...next.water_level_cm, updated_by: userRole },
      };
      setThresholds(enriched);
      persistThresholds(enriched);
      void saveThresholdsToServer(enriched);
      appendAudit(
        'UPDATE_THRESHOLDS',
        'RHIZO-STN-01',
        'Saved mangrove alert thresholds and source citations.'
      );
    },
    [userRole, addToast, appendAudit]
  );

  const handleUpdateCloudConfig = useCallback(
    (next: CloudIntegrationConfig) => {
      if (userRole !== 'ADMIN') {
        addToast('warning', 'Admin Permission Required', 'Sign in as Admin to update gateway settings.');
        return;
      }
      setCloudConfig(next);
      persistCloudConfig(next);
      appendAudit('UPDATE_CLOUD_CONFIG', 'RHIZO-STN-01', `Updated gateway mode to ${next.mode}.`);
    },
    [userRole, addToast, appendAudit]
  );

  const handleInjectPayload = useCallback(
    async (payload: IngestionPayload) => {
      if (userRole !== 'ADMIN') {
        addToast('warning', 'Admin Permission Required', 'Only Admin role can inject simulator packets.');
        return;
      }
      const { reading, capture, newAlerts } = await processIngestionPacket(
        payload,
        calibration,
        thresholds,
        cloudConfig,
        alerts
      );

      setDeviceStatus((prev) => {
        const next: StationDeviceStatus = {
          ...prev,
          status: 'ONLINE',
          last_heartbeat_at: payload.timestamp,
        };
        persistDeviceStatus(next);
        return next;
      });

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

      appendAudit(
        'SIMULATE_PACKET',
        payload.station_id,
        capture
          ? `Simulated ESP32 + RPi 5 capture (${capture.mangrove_status}).`
          : `Simulated ESP32 reading (pH ${reading.calibrated.ph.toFixed(2)}).`
      );
    },
    [userRole, calibration, thresholds, cloudConfig, alerts, addToast, appendAudit]
  );

  const handleSimulateDeviceOffline = useCallback(() => {
    if (userRole !== 'ADMIN') {
      addToast('warning', 'Admin Permission Required', 'Only Admin role can simulate device outage.');
      return;
    }
    const now = new Date().toISOString();
    setDeviceStatus((prev) => {
      const next: StationDeviceStatus = { ...prev, status: 'OFFLINE' };
      persistDeviceStatus(next);
      return next;
    });
    if (
      !shouldDebounceAlert(
        alerts,
        { source: 'DEVICE_HEARTBEAT', title: 'Station Offline — Missed Gateway Heartbeat' },
        now,
        10
      )
    ) {
      const offlineAlert: IncidentAlert = {
        id: `alt-offline-${Date.now()}`,
        station_id: deviceStatus.device_id,
        timestamp: now,
        source: 'DEVICE_HEARTBEAT',
        severity: 'critical',
        title: 'Station Offline — Missed Gateway Heartbeat',
        description:
          'Raspberry Pi 5 gateway missed its scheduled heartbeat check. Offline SQLite queue is buffering ESP32 sensor readings.',
        acknowledged: false,
        verification_status: 'Unverified',
        notifications: [],
      };
      setAlerts((prev) => {
        const next = [offlineAlert, ...prev];
        persistAlerts(next);
        return next;
      });
      addToast('critical', offlineAlert.title, offlineAlert.description);
    } else {
      addToast('critical', 'Station Marked Offline', 'Gateway status switched to OFFLINE.');
    }
    void triggerServerDeviceOffline();
    appendAudit(
      'DEVICE_OFFLINE_SIMULATED',
      deviceStatus.device_id,
      'Triggered missed gateway heartbeat scenario.'
    );
  }, [userRole, alerts, deviceStatus.device_id, addToast, appendAudit]);

  const handleRestoreHeartbeat = useCallback(() => {
    if (userRole !== 'ADMIN') {
      addToast('warning', 'Admin Permission Required', 'Only Admin role can restore station heartbeat.');
      return;
    }
    const now = new Date().toISOString();
    setDeviceStatus((prev) => {
      const next: StationDeviceStatus = {
        ...prev,
        status: 'ONLINE',
        last_heartbeat_at: now,
      };
      persistDeviceStatus(next);
      return next;
    });
    setAlerts((prev) => {
      const hasOpenOffline = prev.some((a) => a.source === 'DEVICE_HEARTBEAT' && !a.acknowledged);
      if (!hasOpenOffline) return prev;
      const next = prev.map((a) =>
        a.source === 'DEVICE_HEARTBEAT' && !a.acknowledged
          ? { ...a, acknowledged: true, verification_status: 'Resolved' as const }
          : a
      );
      persistAlerts(next);
      return next;
    });
    void sendServerHeartbeat();
    appendAudit(
      'DEVICE_HEARTBEAT_RESTORED',
      deviceStatus.device_id,
      'Restored Raspberry Pi 5 gateway heartbeat (ONLINE).'
    );
    addToast('success', 'Gateway Heartbeat Restored', 'RHIZO-STN-01 is back ONLINE and syncing.');
  }, [userRole, deviceStatus.device_id, appendAudit, addToast]);

  const handleAcknowledgeAlert = useCallback(
    (alertId: string) => {
      setAlerts((prev) => {
        const next = prev.map((a) => (a.id === alertId ? { ...a, acknowledged: true } : a));
        persistAlerts(next);
        return next;
      });
      void acknowledgeAlertOnServer(alertId);
      appendAudit('ACKNOWLEDGE_ALERT', alertId, 'Marked incident alert as checked by ranger.');
    },
    [appendAudit]
  );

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
      appendAudit(
        'DISPATCH_LGU_WEBHOOK',
        alertId,
        `Dispatched ${record.channel} to ${record.recipient}.`
      );
      addToast(
        'info',
        'LGU Alert Dispatched',
        `${record.channel} delivered to ${record.recipient} in ${record.latency_ms} ms.`
      );
    },
    [alerts, cloudConfig, addToast, appendAudit]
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
      appendAudit(
        'ACKNOWLEDGE_LGU_RECEIPT',
        notificationId,
        `Confirmed LGU receipt for alert ${alertId}.`
      );
    },
    [appendAudit]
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

      void verifyCaptureOnServer(captureId, status, notes);
      appendAudit('VERIFY_CAPTURE', captureId, `Set sighting status to ${status}.`);
      addToast('success', 'LGU Evaluation Recorded', `Capture marked as ${status}.`);
    },
    [addToast, appendAudit]
  );

  const handleSyncSupabase = useCallback(async () => {
    if (userRole !== 'ADMIN') {
      addToast('warning', 'Admin Permission Required', 'Sign in as Admin to pull cloud records.');
      return;
    }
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
    appendAudit('SYNC_SUPABASE', 'RHIZO-STN-01', 'Synced coastal telemetry records from Supabase.');
    addToast('success', 'Supabase Telemetry Synced', 'Pulled latest coastal records from cloud database.');
  }, [userRole, cloudConfig, addToast, appendAudit]);

  const handleResetDemoData = useCallback(() => {
    if (userRole !== 'ADMIN') {
      addToast('warning', 'Admin Permission Required', 'Sign in as Admin to reset baseline telemetry.');
      return;
    }
    const fresh = resetAllDemoData();
    setReadings(fresh.readings);
    setCaptures(fresh.captures);
    setAlerts(fresh.alerts);
    setCalibration(fresh.calibration);
    setThresholds(fresh.thresholds);
    setCloudConfig(fresh.cloudConfig);
    setAuditLogs(fresh.auditLogs);
    setDeviceStatus(fresh.deviceStatus);
    addToast('info', 'Baseline Telemetry Restored', '24-hour coastal dataset and defaults reset.');
  }, [userRole, addToast]);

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

  // Enforce hierarchical tab boundaries even on state edges
  const safeActiveTab: ActiveTab = useMemo(() => {
    if (visibleNavItems.some((item) => item.id === activeTab)) {
      return activeTab;
    }
    return session?.landingTab ?? 'overview';
  }, [visibleNavItems, activeTab, session?.landingTab]);

  if (!session) {
    return (
      <>
        <LoginScreen
          theme={theme}
          onToggleTheme={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
          onAuthenticated={handleAuthenticated}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
        <OfflineIndicator />
      </>
    );
  }

  return (
    <div className="min-h-screen flex coastal-canvas text-slate-900 dark:text-slate-100 overflow-x-hidden">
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
              {roleMeta.hubSubtitle}
            </p>
          </div>
        </div>

        <nav className="flex-1 px-4 py-5 space-y-1.5" aria-label="Primary Navigation">
          {visibleNavItems.map((item) => {
            const Icon = item.icon;
            const active = safeActiveTab === item.id;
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
                      active
                        ? 'bg-white/20 text-white'
                        : 'bg-red-500/15 text-red-600 dark:text-red-400'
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
          <div className="rounded-xl border border-emerald-900/10 dark:border-teal-400/15 bg-emerald-950/[0.03] dark:bg-[#0B2027] px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-slate-800 dark:text-slate-100 truncate">
                {session.displayName}
              </span>
              <span
                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider shrink-0 ${roleMeta.badgeClass}`}
              >
                {roleMeta.badgeLabel}
              </span>
            </div>
            <button
              type="button"
              onClick={handleSignOut}
              className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-teal-300 hover:underline"
            >
              <LogOut className="h-3 w-3" />
              Switch Role / Sign Out
            </button>
          </div>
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
        <header className="sticky top-0 z-20 flex items-center justify-between gap-1.5 sm:gap-4 border-b border-emerald-900/10 dark:border-teal-400/15 bg-white/85 dark:bg-[#07171C]/90 backdrop-blur-md px-2.5 sm:px-6 h-14 sm:h-16 no-print">
          <div className="flex items-center gap-1.5 sm:gap-2 min-w-0 shrink-0">
            <div className="md:hidden flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-lg bg-gradient-to-br from-emerald-600 to-teal-700 text-white shrink-0">
              <Sprout className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </div>
            <span className="hidden min-[420px]:inline md:hidden font-display text-sm sm:text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap">
              RhizoGuard
            </span>
            <span className="hidden md:inline font-display text-base font-semibold text-slate-900 dark:text-slate-100 truncate">
              {visibleNavItems.find((n) => n.id === safeActiveTab)?.label}
            </span>
          </div>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            {/* Authenticated Role Badge */}
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg sm:rounded-xl border px-2 sm:px-2.5 py-1 sm:py-1.5 text-[11px] sm:text-xs font-semibold whitespace-nowrap min-h-[34px] sm:min-h-[36px] ${roleMeta.badgeClass}`}
              title={`${roleMeta.badgeLabel}: ${session.displayName}`}
            >
              {userRole === 'PERSONNEL' ? (
                <Shield className="h-3.5 w-3.5 shrink-0" />
              ) : (
                <Sliders className="h-3.5 w-3.5 shrink-0" />
              )}
              <span>{roleMeta.badgeLabel}</span>
            </span>

            {/* Field View vs Engineer View Segmented Toggle */}
            <div
              role="group"
              aria-label="Dashboard detail view mode"
              className="inline-flex items-center rounded-lg sm:rounded-xl border border-emerald-900/15 dark:border-teal-400/20 bg-emerald-950/[0.04] dark:bg-[#0B2027] p-0.5"
            >
              <button
                type="button"
                aria-pressed={effectiveViewMode === 'field'}
                onClick={() => setViewMode('field')}
                className={`rounded-md sm:rounded-lg px-1.5 sm:px-2.5 py-1 sm:py-1.5 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap min-h-[30px] sm:min-h-[32px] ${
                  effectiveViewMode === 'field'
                    ? 'bg-emerald-700 dark:bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                <span className="sm:hidden">Field</span>
                <span className="hidden sm:inline">Field View</span>
              </button>
              <button
                type="button"
                aria-pressed={effectiveViewMode === 'engineer'}
                onClick={() => setViewMode('engineer')}
                className={`rounded-md sm:rounded-lg px-1.5 sm:px-2.5 py-1 sm:py-1.5 text-[11px] sm:text-xs font-semibold transition-colors whitespace-nowrap min-h-[30px] sm:min-h-[32px] ${
                  effectiveViewMode === 'engineer'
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
              aria-label={
                theme === 'dark'
                  ? 'Switch to Sunlit Estuary Daylight Mode'
                  : 'Switch to Mangrove Canopy Night Mode'
              }
              className="inline-flex items-center justify-center gap-1.5 rounded-lg sm:rounded-xl border border-emerald-900/15 dark:border-teal-400/25 bg-white dark:bg-[#0E262E] px-2 sm:px-3 py-1.5 sm:py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-emerald-50 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap min-h-[34px] sm:min-h-[38px]"
            >
              {theme === 'dark' ? (
                <>
                  <Sun className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-amber-400 shrink-0" />
                  <span className="hidden lg:inline">Daylight Mode</span>
                </>
              ) : (
                <>
                  <Moon className="h-3.5 w-3.5 sm:h-4 sm:w-4 text-emerald-800 shrink-0" />
                  <span className="hidden lg:inline">Canopy Night</span>
                </>
              )}
            </button>

            {/* Alerts Drawer Bell (hidden on <sm where bottom tab bar shows Alerts) */}
            <button
              type="button"
              onClick={() => setDrawerOpen(true)}
              aria-label={`Open Alerts Drawer (${unacknowledgedCount} unacknowledged)`}
              className="hidden sm:inline-flex relative items-center gap-1.5 rounded-xl bg-emerald-800 dark:bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 dark:hover:bg-emerald-500 transition-colors whitespace-nowrap min-h-[38px]"
            >
              <Bell className="h-4 w-4 shrink-0" />
              <span>Alerts</span>
              <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-white/15">
                {unacknowledgedCount}
              </span>
            </button>

            {/* Sign Out / Switch Role */}
            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Sign out and switch role"
              className="inline-flex items-center justify-center gap-1.5 rounded-lg sm:rounded-xl border border-emerald-900/15 dark:border-teal-400/25 bg-white dark:bg-[#0E262E] px-2 sm:px-3 py-1.5 sm:py-2 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:text-rose-700 dark:hover:text-rose-300 transition-colors whitespace-nowrap min-h-[34px] sm:min-h-[38px]"
            >
              <LogOut className="h-3.5 w-3.5 sm:h-4 sm:w-4 shrink-0" />
              <span className="hidden sm:inline">Switch Role</span>
            </button>
          </div>
        </header>

        {/* Active View Viewport */}
        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 pb-24 md:pb-10 max-w-7xl w-full mx-auto">
          {safeActiveTab === 'overview' && (
            <OverviewDashboard
              readings={readings}
              captures={captures}
              latestCapture={captures[0]}
              alerts={alerts}
              calibration={calibration}
              thresholds={thresholds}
              cloudConfig={cloudConfig}
              deviceStatus={deviceStatus}
              sseConnected={sseConnected}
              viewMode={effectiveViewMode}
              userRole={userRole}
              onInspectCapture={(cap) => {
                setSelectedCapture(cap);
                setActiveTab('vision');
              }}
              onNavigateToVision={() => setActiveTab('vision')}
              onNavigateToAlerts={() => setActiveTab('alerts')}
              onNavigateToSimulator={() => setActiveTab('console')}
            />
          )}

          {safeActiveTab === 'vision' && (
            <VisionMonitorView
              captures={captures}
              selectedCapture={selectedCapture}
              viewMode={effectiveViewMode}
              userRole={userRole}
              onSelectCapture={setSelectedCapture}
              onUpdateVerification={handleUpdateVerification}
              onUploadCapture={handleUploadedCapture}
              onUpdateCapture={handleUpdateCapture}
              onDeleteCapture={handleDeleteCapture}
            />
          )}

          {safeActiveTab === 'alerts' && (
            <AlertsLogView
              readings={readings}
              captures={captures}
              alerts={alerts}
              auditLogs={auditLogs}
              viewMode={effectiveViewMode}
              userRole={userRole}
              onAcknowledgeAlert={handleAcknowledgeAlert}
              onDispatchNotification={(id) => void handleDispatchNotification(id)}
              onMarkNotificationAcknowledged={handleMarkNotificationAcknowledged}
              onInspectCapture={inspectCaptureById}
              onNotifyToast={(title, msg) => addToast('success', title, msg)}
            />
          )}

          {safeActiveTab === 'console' && userRole === 'ADMIN' && (
            <HardwareConsoleView
              calibration={calibration}
              thresholds={thresholds}
              cloudConfig={cloudConfig}
              deviceStatus={deviceStatus}
              auditLogs={auditLogs}
              viewMode={effectiveViewMode}
              userRole={userRole}
              onUpdateCalibration={handleUpdateCalibration}
              onUpdateThresholds={handleUpdateThresholds}
              onUpdateCloudConfig={handleUpdateCloudConfig}
              onInjectPayload={handleInjectPayload}
              onRefreshAuditLogs={pullServerState}
              onSimulateOffline={handleSimulateDeviceOffline}
              onRestoreHeartbeat={handleRestoreHeartbeat}
              onSyncSupabase={handleSyncSupabase}
              onResetDemoData={handleResetDemoData}
              onNotifyToast={(title, msg) => addToast('info', title, msg)}
            />
          )}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar */}
      <nav
        aria-label="Mobile Navigation"
        className={`md:hidden fixed bottom-0 left-0 right-0 z-30 border-t border-emerald-900/10 dark:border-teal-400/15 bg-white/95 dark:bg-[#081A20]/95 backdrop-blur-md grid h-16 no-print ${
          visibleNavItems.length === 2
            ? 'grid-cols-2'
            : visibleNavItems.length === 3
              ? 'grid-cols-3'
              : 'grid-cols-4'
        }`}
      >
        {visibleNavItems.map((item) => {
          const Icon = item.icon;
          const active = safeActiveTab === item.id;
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
        userRole={userRole}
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
