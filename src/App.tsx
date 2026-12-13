import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Archive,
  Bell,
  Camera,
  CircleCheck,
  Ellipsis,
  FileText,
  LogOut,
  MapPin,
  Moon,
  Shield,
  Sliders,
  Sprout,
  Sun,
  Users,
  X,
} from 'lucide-react';
import { motion, useReducedMotion } from 'motion/react';
import { AlertDrawer } from './components/AlertDrawer';
import { AlertDraftDialog } from './components/AlertDraftDialog';
import type { AlertDeliveryChannel, AlertDraftRecipient } from './utils/alertMessage';
import { AlertsLogView } from './components/AlertsLogView';
import { DashboardDialog } from './components/DashboardDialog';
import { HardwareConsoleView } from './components/HardwareConsoleView';
import { LoginScreen } from './components/LoginScreen';
import { NotificationContactsDialog } from './components/NotificationContactsDialog';
import { OverviewDashboard } from './components/OverviewDashboard';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import { ToastContainer } from './components/ToastContainer';
import { ResearchArchiveView } from './components/ResearchArchiveView';
import { VisionMonitorView } from './components/VisionMonitorView';
import {
  type DashboardViewMode,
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
  rememberDeletedCaptures,
  resetAllDemoData,
  saveThemePreference,
  saveUserRolePreference,
  saveViewModePreference,
} from './services/dataService';
import {
  acknowledgeAlertOnServer,
  deletePlantCapture,
  fetchTelemetryState,
  fetchSightingEvidence,
  logoutSession,
  notifyAlertContacts,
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
  const monitoring: RoleNavItem[] = [
    { id: 'overview', label: 'Overview', mobileLabel: 'Overview', icon: Sprout },
    { id: 'vision', label: 'Sightings', mobileLabel: 'Sightings', icon: Camera },
    { id: 'alerts', label: role === 'PERSONNEL' ? 'Patrol alerts' : 'Alerts', mobileLabel: 'Alerts', icon: Bell },
    { id: 'archive', label: 'Research archive', mobileLabel: 'Archive', icon: Archive },
  ];
  return role === 'ADMIN'
    ? [...monitoring, { id: 'console', label: 'Devices & setup', mobileLabel: 'Devices', icon: Sliders }]
    : monitoring;
}

function getRoleMeta(role: UserRole): {
  badgeLabel: string;
  badgeClass: string;
} {
  if (role === 'ADMIN') {
    return {
      badgeLabel: 'Admin',
      badgeClass:
        'bg-emerald-500/15 text-emerald-800 dark:text-emerald-200 border-emerald-500/30',
    };
  }
  return {
    badgeLabel: role === 'VIEWER' ? 'Viewer' : 'Ranger',
    badgeClass: 'bg-teal-500/15 text-teal-800 dark:text-teal-200 border-teal-500/30',
  };
}

export default function App() {
  const reducedMotion = useReducedMotion();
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
  const [moreOpen, setMoreOpen] = useState(false);
  const [notificationContactsOpen, setNotificationContactsOpen] = useState(false);
  const [sendingAlert, setSendingAlert] = useState<string | null>(null);
  const [alertDraft, setAlertDraft] = useState<{ alert: IncidentAlert; recipients: AlertDraftRecipient[] } | null>(null);
  const [printSummaryOpen, setPrintSummaryOpen] = useState(false);
  const [uploadRequested, setUploadRequested] = useState(false);
  const [staffRequested, setStaffRequested] = useState(false);
  const [toasts, setToasts] = useState<ToastNotification[]>([]);
  const pendingAdminSync = useRef(false);
  const [fieldMode, setFieldMode] = useState(false);
  const [stationDevices, setStationDevices] = useState<Record<string, StationDeviceStatus>>({});
  const [sseConnected, setSseConnected] = useState(false);

  const userRole: UserRole = session?.role ?? 'PERSONNEL';
  const isSimulation = !fieldMode && cloudConfig.mode === 'SIMULATION';
  const effectiveViewMode: DashboardViewMode = userRole === 'ADMIN' ? viewMode : 'field';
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
    const deletedOnServer = new Set(Array.isArray(data.deletedCaptureIds) ? data.deletedCaptureIds : []);
    const deleted = rememberDeletedCaptures(deletedOnServer);
    if (Array.isArray(data.readings)) {
      setReadings(data.readings);
      persistReadings(data.readings);
    }
    if (Array.isArray(data.captures)) {
      const visible = data.captures.filter((capture) => !deleted.has(capture.id));
      setCaptures(visible);
      persistCaptures(visible);
      // Replay previously recorded browser removals when a stale or freshly seeded server returns them.
      for (const capture of data.captures) {
        if (deleted.has(capture.id) && !deletedOnServer.has(capture.id)) {
          void deletePlantCapture(capture.id);
        }
      }
    }
    if (Array.isArray(data.alerts)) {
      const visible = data.alerts.filter((alert) => !alert.capture_id || !deleted.has(alert.capture_id));
      setAlerts(visible);
      persistAlerts(visible);
    }
    setSelectedCapture((capture) => capture && deleted.has(capture.id) ? null : capture);
    if (Array.isArray(data.auditLogs)) {
      setAuditLogs(data.auditLogs);
      persistAuditLogs(data.auditLogs);
    }
    if (data.stationDevices) setStationDevices(data.stationDevices);
    setFieldMode(Boolean(data.fieldMode));
    if (data.thresholds) setThresholds(data.thresholds);
    if (data.calibration) setCalibration(data.calibration);
    if (data.deviceStatus) {
      setDeviceStatus(data.deviceStatus);
      persistDeviceStatus(data.deviceStatus);
    }
  }, []);

  // Keep server-side AI & MCP store synchronized when Admin session is active
  useEffect(() => {
    if (session?.role !== 'ADMIN' || !pendingAdminSync.current) return;
    pendingAdminSync.current = false;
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
    void pullServerState();
    const unsubscribe = subscribeTelemetryStream((evt) => {
      if (evt === 'disconnected') {
        setSseConnected(false);
        return;
      }
      if (evt === 'connected') {
        setSseConnected(true);
        return;
      }
      if (
        evt === 'readings_ingested' ||
        evt === 'telemetry_ingested' ||
        evt === 'device_heartbeat' ||
        evt === 'device_offline' ||
        evt === 'capture_registered' ||
        evt === 'assessment_recorded' ||
        evt === 'detection_recorded' ||
        evt === 'capture_uploaded' ||
        evt === 'capture_updated' ||
        evt === 'capture_deleted' ||
        evt === 'capture_verified' ||
        evt === 'alert_created' ||
        evt === 'alert_notification' ||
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
      pendingAdminSync.current = false;
      setAuthToken(nextSession.token);
      setSession(nextSession);
      setSelectedCapture(null);
      setDrawerOpen(false);
      setMoreOpen(false);
      setPrintSummaryOpen(false);
      setUploadRequested(false);
      setActiveTab(nextSession.landingTab);
      const sightingId = new URLSearchParams(window.location.search).get('sighting');
      if (sightingId) {
        void fetchSightingEvidence(sightingId).then((capture) => {
          if (capture) { setSelectedCapture(capture); setActiveTab('vision'); }
          else addToast('warning', 'Sighting unavailable', 'This sighting may have been removed.');
        }).catch(() => addToast('warning', 'Sighting unavailable', 'The evidence could not be loaded.'));
      }
      addToast(
        'success',
        `Signed in as ${getRoleMeta(nextSession.role).badgeLabel}`,
        nextSession.role === 'PERSONNEL'
          ? `Routed directly to Patrol Queue (${nextSession.displayName}).`
          : `Welcome, ${nextSession.displayName}.`
      );
    },
    [addToast]
  );

  const handleSignOut = useCallback(() => {
    void logoutSession().finally(() => {
      setAuthToken(null);
      setSession(null);
      setAlertDraft(null);
      setDrawerOpen(false);
      setNotificationContactsOpen(false);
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
      rememberDeletedCaptures([captureId]);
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
      if (userRole === 'ADMIN') pendingAdminSync.current = true;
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

  const handleDispatchNotification = useCallback(async (alertId: string, channel?: AlertDeliveryChannel) => {
    if (sendingAlert) return;
    const alert = alerts.find((item) => item.id === alertId);
    if (!alert) return;
    setSendingAlert(alertId);
    try {
      const result = await notifyAlertContacts(alertId, channel);
      if (!result.ok) {
        addToast('warning', 'Notification unavailable', result.error ?? 'The alert could not be sent.');
        return;
      }
      const records = result.records ?? [];
      if (records.length) setAlerts((prev) => {
        const next = prev.map((alert) => {
          if (alert.id !== alertId) return alert;
          const seen = new Set(records.map((record) => record.id));
          return { ...alert, notifications: [...records, ...alert.notifications.filter((record) => !seen.has(record.id))] };
        });
        persistAlerts(next);
        return next;
      });
      const sent = records.filter((record) => record.status === 'Sent').map((record) => record.channel);
      if (result.drafts?.length) {
        setDrawerOpen(false);
        setAlertDraft({ alert, recipients: result.drafts });
      }
      if (sent.length) addToast('success', 'LGU notification', sent.length + ' station notification(s) accepted for delivery.');
    } finally {
      setSendingAlert(null);
    }
  }, [addToast, alerts, sendingAlert]);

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
        'Connect using your Supabase Project URL and publishable key first.'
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
      const deleted = rememberDeletedCaptures();
      const visible = result.captures.filter((capture) => !deleted.has(capture.id));
      setCaptures(visible);
      persistCaptures(visible);
    }
    if (result.alerts) {
      const deleted = rememberDeletedCaptures();
      const visible = result.alerts.filter((alert) => !alert.capture_id || !deleted.has(alert.capture_id));
      setAlerts(visible);
      persistAlerts(visible);
    }
    appendAudit('SYNC_SUPABASE', 'RHIZO-STN-01', 'Synced coastal telemetry records from Supabase.');
    addToast('success', 'Supabase Telemetry Synced', 'Pulled latest coastal records from cloud database.');
  }, [userRole, cloudConfig, addToast, appendAudit]);

  const handleResetDemoData = useCallback(() => {
    if (userRole !== 'ADMIN') {
      addToast('warning', 'Admin Permission Required', 'Sign in as Admin to reset baseline telemetry.');
      return;
    }
    pendingAdminSync.current = true;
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

  const openSighting = useCallback((capture: VisionCapture) => {
    setSelectedCapture(capture);
    setActiveTab('vision');
  }, []);

  const inspectCaptureById = useCallback((captureId: string) => {
    const found = captures.find((capture) => capture.id === captureId);
    if (found) { openSighting(found); return; }
    void fetchSightingEvidence(captureId).then((capture) => {
      if (capture) openSighting(capture);
      else addToast('warning', 'Sighting unavailable', 'This sighting may have been removed.');
    }).catch(() => addToast('warning', 'Sighting unavailable', 'The evidence could not be loaded.'));
  }, [captures, openSighting, addToast]);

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

  useEffect(() => {
    if (!staffRequested || safeActiveTab !== 'console') return;
    const section = document.getElementById('staff-accounts');
    section?.scrollIntoView({ block: 'start' });
    section?.focus({ preventScroll: true });
    setStaffRequested(false);
  }, [staffRequested, safeActiveTab]);

  const openStaffAccounts = () => {
    setMoreOpen(false);
    setStaffRequested(true);
    setActiveTab('console');
  };

  const openPrintSummary = () => {
    setMoreOpen(false);
    setActiveTab('alerts');
    setPrintSummaryOpen(true);
  };

  const openSightingUpload = () => {
    setUploadRequested(true);
    setActiveTab('vision');
  };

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
    <div className="dashboard-shell min-h-dvh flex coastal-canvas">
      <a className="skip-link no-print" href="#workspace">Skip to content</a>

      <aside className="workspace-sidebar hidden md:flex md:w-52 lg:w-60 md:flex-col md:fixed md:inset-y-0 z-30 no-print">
        <div className="flex items-center gap-3 px-5 py-6">
          <span className="brand-mark grid h-10 w-10 place-items-center shrink-0"><Sprout className="h-5 w-5" /></span>
          <p className="font-display text-xl font-semibold tracking-tight">RhizoGuard</p>
        </div>
        <nav className="flex-1 px-3 py-4 space-y-1.5" aria-label="Primary navigation">
          <p className="workspace-nav-heading px-3 pb-2">Monitoring</p>
          {visibleNavItems.filter(({ id }) => id !== 'console').map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" onClick={() => setActiveTab(id)} aria-current={safeActiveTab === id ? 'page' : undefined}
              className="workspace-nav-item w-full flex items-center gap-2.5 px-3 py-2 text-sm font-semibold">
              <Icon className="h-4 w-4 shrink-0" />
              <span className="text-left">{label}</span>
              {id === 'alerts' && unacknowledgedCount > 0 && (
                <span className="nav-count ml-auto font-mono text-xs px-1.5 py-0.5 rounded-md">{unacknowledgedCount}</span>
              )}
            </button>
          ))}
          {userRole === 'ADMIN' && (
            <div className="pt-4 space-y-1">
              <p className="workspace-nav-heading px-3 pb-1">Operations</p>
              <button type="button" onClick={() => setActiveTab('console')} aria-current={safeActiveTab === 'console' ? 'page' : undefined}
                className="workspace-nav-item w-full flex items-center gap-2.5 px-3 text-sm font-semibold"><Sliders className="h-4 w-4" /> Devices &amp; setup</button>
              <button type="button" onClick={openStaffAccounts} className="workspace-nav-item w-full flex items-center gap-2.5 px-3 text-sm font-semibold"><Users className="h-4 w-4" /> Staff accounts</button>
            </div>
          )}
          <div className="pt-4">
            <p className="workspace-nav-heading px-3 pb-1">Reporting</p>
            <button type="button" onClick={openPrintSummary} className="workspace-nav-item w-full flex items-center gap-2.5 px-3 text-sm font-semibold"><FileText className="h-4 w-4" /> LGU report</button>
          </div>
        </nav>
        <div className="workspace-sidebar-footer p-4 space-y-3">
          <PWAInstallButton />
          <p className="flex items-center gap-1.5 text-xs text-[var(--muted)]">
            {deviceStatus.status === 'ONLINE' ? <CircleCheck className="h-4 w-4 text-[var(--accent-ink)]" /> : <Sliders className="h-4 w-4" />}
            {isSimulation ? 'Simulation mode' : deviceStatus.status === 'ONLINE' ? 'Station online' : 'Station offline'}
          </p>
          <div className="rounded-xl border border-[var(--line)] bg-[var(--surface-alt)] px-3 pt-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold truncate">{session.displayName}</span>
              <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase shrink-0 ${roleMeta.badgeClass}`}>
                {roleMeta.badgeLabel}
              </span>
            </div>
            {session.stationId && <p className="mt-1 text-xs text-[var(--muted)]">{session.stationId}</p>}
            <button type="button" className="block py-2 text-xs font-semibold text-[var(--accent-ink)] hover:underline" onClick={() => setNotificationContactsOpen(true)}>Notification contacts</button>
            <button type="button" onClick={handleSignOut} className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--accent-ink)] hover:underline">
              <LogOut className="h-3.5 w-3.5" /> Sign out
            </button>
          </div>
          <div className="flex gap-2 items-start text-xs text-[var(--muted)]">
            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--accent-ink)]" />
            <span>Tawsan Mangrove Forest Ecopark</span>
          </div>
        </div>
      </aside>

      <div className="flex-1 md:pl-52 lg:pl-60 flex flex-col min-w-0">
        <header className="workspace-header sticky top-0 z-20 flex items-center justify-between gap-1.5 sm:gap-4 px-2.5 sm:px-6 h-16 no-print">
          <div className="flex items-center gap-2 min-w-0">
            <span className="brand-mark md:hidden grid h-8 w-8 place-items-center shrink-0"><Sprout className="h-4 w-4" /></span>
            <span className="hidden min-[430px]:inline md:hidden font-display font-semibold truncate">RhizoGuard</span>
            <span className="hidden md:inline text-sm font-semibold text-[var(--muted)] truncate">{visibleNavItems.find((item) => item.id === safeActiveTab)?.label}</span>
          </div>

          <div className="flex items-center gap-1 sm:gap-2 shrink-0">
            <span className={`hidden min-[370px]:inline-flex items-center gap-1.5 rounded-lg border px-2 sm:px-2.5 py-1 text-xs font-semibold ${roleMeta.badgeClass}`}
              title={`${roleMeta.badgeLabel}: ${session.displayName}`}>
              {userRole === 'PERSONNEL' ? <Shield className="h-3.5 w-3.5 shrink-0" /> : <Sliders className="h-3.5 w-3.5 shrink-0" />}
              {roleMeta.badgeLabel}
            </span>
            {userRole === 'ADMIN' && <div role="group" aria-label="Dashboard detail view mode" className="segmented-control desktop-detail-control flex-nowrap">
              <button type="button" onClick={() => setViewMode('field')} aria-pressed={effectiveViewMode === 'field'} className="control-option px-2.5 text-xs font-semibold whitespace-nowrap">
                <span className="sm:hidden">Field</span><span className="hidden sm:inline">Field View</span>
              </button>
              <button type="button" onClick={() => setViewMode('engineer')} aria-pressed={effectiveViewMode === 'engineer'} className="control-option px-2.5 text-xs font-semibold whitespace-nowrap">
                <span className="sm:hidden">Eng</span><span className="hidden sm:inline">Engineer View</span>
              </button>
            </div>}
            <button type="button" className="icon-control header-theme-control" onClick={() => setTheme((prev) => (prev === 'dark' ? 'light' : 'dark'))}
              aria-label={theme === 'dark' ? 'Switch to daylight mode' : 'Switch to night mode'}>
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <button type="button" className="icon-control relative" onClick={() => setDrawerOpen(true)} aria-label={`Open Alerts Drawer (${unacknowledgedCount} unacknowledged)`}>
              <Bell className="h-4 w-4" />
              {unacknowledgedCount > 0 && (
                <span className="nav-count absolute -top-1 -right-1 rounded-full px-1 font-mono text-[10px]" aria-hidden="true">{unacknowledgedCount}</span>
              )}
            </button>
          </div>
        </header>

        <main id="workspace" tabIndex={-1} className="workspace-main flex-1 px-4 sm:px-6 xl:px-9 pt-6 sm:pt-8 max-w-[100rem] w-full mx-auto">
          <motion.div className="workspace-view" key={safeActiveTab} initial={reducedMotion ? false : { opacity: 0, y: 5 }}
            animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18, ease: 'easeOut' }}>
            {safeActiveTab === 'overview' && (
              <OverviewDashboard
                readings={readings}
                captures={captures}
                accountStationId={session.stationId}
                stationDevices={stationDevices}
                simulation={isSimulation}
                alerts={alerts}
                calibration={calibration}
                thresholds={thresholds}
                deviceStatus={deviceStatus}
                sseConnected={sseConnected}
                viewMode={effectiveViewMode}
                userRole={userRole}
                onInspectCapture={(cap) => {
                  setSelectedCapture(cap);
                  setActiveTab('vision');
                }}
                onNavigateToVision={() => setActiveTab('vision')}
                onAddSighting={openSightingUpload}
                onNavigateToAlerts={() => setActiveTab('alerts')}
                onNavigateToSimulator={() => setActiveTab('console')}
              />
            )}

            {safeActiveTab === 'vision' && (
              <VisionMonitorView
                accountStationId={session.stationId}
                captures={captures}
                alerts={alerts}
                readings={readings}
                thresholds={thresholds}
                simulation={isSimulation}
                selectedCapture={selectedCapture}
                selectedCaptureReadOnly={Boolean(selectedCapture && !captures.some((capture) => capture.id === selectedCapture.id))}
                viewMode={effectiveViewMode}
                userRole={userRole}
                onSelectCapture={setSelectedCapture}
                uploadRequested={uploadRequested}
                onUploadRequestHandled={() => setUploadRequested(false)}
                onUpdateVerification={handleUpdateVerification}
                onUploadCapture={handleUploadedCapture}
                onUpdateCapture={handleUpdateCapture}
                onDeleteCapture={handleDeleteCapture}
              />
            )}

            {safeActiveTab === 'archive' && <ResearchArchiveView onInspect={openSighting} />}

            {safeActiveTab === 'alerts' && (
              <AlertsLogView
                readings={readings}
                captures={captures}
                alerts={alerts}
                auditLogs={auditLogs}
                viewMode={effectiveViewMode}
                userRole={userRole}
                onAcknowledgeAlert={handleAcknowledgeAlert}
                sendingAlert={sendingAlert}
                onDispatchNotification={(id, channel) => void handleDispatchNotification(id, channel)}
                onMarkNotificationAcknowledged={handleMarkNotificationAcknowledged}
                deviceStatus={deviceStatus}
                simulation={isSimulation}
                showPrintSummary={printSummaryOpen}
                setShowPrintSummary={setPrintSummaryOpen}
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
                stationDevices={stationDevices}
                latestReading={readings.at(-1)}
                auditLogs={auditLogs}
                viewMode={effectiveViewMode}
                userRole={userRole}
                onUpdateCalibration={handleUpdateCalibration}
                onUpdateThresholds={handleUpdateThresholds}
                onUpdateCloudConfig={handleUpdateCloudConfig}
                onInjectPayload={handleInjectPayload}
                onRefreshAuditLogs={pullServerState}
                onAccountStationChanged={(username, stationId) => setSession((current) =>
                  current && current.username === username ? { ...current, stationId } : current)}
                onSimulateOffline={handleSimulateDeviceOffline}
                onRestoreHeartbeat={handleRestoreHeartbeat}
                onSyncSupabase={handleSyncSupabase}
                onResetDemoData={handleResetDemoData}
                onNotifyToast={(title, msg) => addToast('info', title, msg)}
              />
            )}
          </motion.div>
        </main>
      </div>

      <nav aria-label="Mobile navigation" className="workspace-tabbar md:hidden fixed bottom-0 left-0 right-0 z-30 grid grid-cols-5 no-print">
        {visibleNavItems.filter(({ id }) => id !== 'console').map(({ id, mobileLabel, icon: Icon }) => (
          <button key={id} type="button" onClick={() => setActiveTab(id)} aria-current={safeActiveTab === id ? 'page' : undefined}
            className="workspace-tab relative flex flex-col items-center justify-center gap-0.5 min-h-16 text-xs font-semibold">
            <span className="tab-icon"><Icon className="h-5 w-5" /></span>
            <span>{mobileLabel}</span>
            {id === 'alerts' && unacknowledgedCount > 0 && <span aria-hidden="true" className="absolute top-1.5 right-4 h-2 w-2 rounded-full bg-[var(--critical)]" />}
          </button>
        ))}
        <button type="button" className="workspace-tab flex flex-col items-center justify-center gap-0.5 text-xs font-semibold"
          onClick={() => setMoreOpen(true)} aria-haspopup="dialog" aria-current={safeActiveTab === 'console' ? 'page' : undefined}>
          <span className="tab-icon"><Ellipsis className="h-5 w-5" /></span>
          More
        </button>
      </nav>
      {moreOpen && (
        <DashboardDialog titleId="more-options-title" onClose={() => setMoreOpen(false)} width="max-w-md">
          <div className="p-4 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 id="more-options-title" className="section-heading">Operations &amp; account</h2>
                <p className="text-sm text-[var(--muted)]">{session.displayName} · {roleMeta.badgeLabel}</p>
              </div>
              <button type="button" className="icon-control" aria-label="Close more options" data-dialog-focus onClick={() => setMoreOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            <div className="workspace-more-actions grid gap-2">
              {session.stationId && <p className="text-sm text-[var(--muted)]">Station {session.stationId}</p>}
              <button type="button" className="secondary-action px-3" onClick={() => { setMoreOpen(false); setNotificationContactsOpen(true); }}>Notification contacts</button>
              {userRole === 'ADMIN' && (
                <>
                  <button type="button" className="secondary-action px-3 justify-start" onClick={() => { setMoreOpen(false); setActiveTab('console'); }}><Sliders className="h-4 w-4" /> Devices &amp; setup</button>
                  <button type="button" className="secondary-action px-3 justify-start" onClick={openStaffAccounts}><Users className="h-4 w-4" /> Staff accounts</button>
                </>
              )}
              <button type="button" className="secondary-action px-3 justify-start" onClick={openPrintSummary}><FileText className="h-4 w-4" /> LGU report</button>
              {userRole === 'ADMIN' && <button type="button" className="secondary-action px-3 justify-start" onClick={() => setViewMode(effectiveViewMode === 'engineer' ? 'field' : 'engineer')}><Sliders className="h-4 w-4" /> {effectiveViewMode === 'engineer' ? 'Switch to field view' : 'Switch to engineer view'}</button>}
              <button type="button" className="secondary-action px-3 justify-start" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>
                {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />} {theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
              </button>
              <button type="button" className="secondary-action px-3 justify-start" onClick={() => { setMoreOpen(false); handleSignOut(); }}><LogOut className="h-4 w-4" /> Sign out</button>
              <PWAInstallButton />
            </div>
          </div>
        </DashboardDialog>
      )}
      {notificationContactsOpen && (
        <NotificationContactsDialog onClose={() => setNotificationContactsOpen(false)} onSaved={(stationId) => {
          setSession((current) => current ? { ...current, stationId } : current);
          setNotificationContactsOpen(false);
          addToast('success', 'Staff contacts saved', 'Your account details were updated.');
        }} />
      )}
      {alertDraft && <AlertDraftDialog {...alertDraft} accountStationId={session.stationId} onClose={() => setAlertDraft(null)} />}
      <AlertDrawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        alerts={alerts}
        userRole={userRole}
        onAcknowledgeAlert={handleAcknowledgeAlert}
        sendingAlert={sendingAlert}
        onDispatchNotification={(id, channel) => void handleDispatchNotification(id, channel)}
        onInspectCapture={inspectCaptureById}
        onNavigateToAlertsPage={() => setActiveTab('alerts')}
      />
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      <OfflineIndicator />
    </div>
  );
}
