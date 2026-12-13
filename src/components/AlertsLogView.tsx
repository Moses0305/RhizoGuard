import React, { useMemo, useState } from 'react';
import type { AlertDeliveryChannel } from '../utils/alertMessage';
import { RecordDateFilter } from './RecordDateFilter';
import { inStationDateRange } from '../utils/recordDates';
import { DashboardDialog } from './DashboardDialog';
import { notificationSummary, prioritizeAlerts, recommendedAlertAction } from '../utils/alertPresentation';
import {
  AlertTriangle,
  Camera,
  Check,
  CheckCircle2,
  Download,
  FileText,
  Printer,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import { CartesianGrid, Line, LineChart, ResponsiveContainer, XAxis, YAxis } from 'recharts';
import type { DashboardViewMode } from '../services/dataService';
import type {
  AuditLogEntry,
  IncidentAlert,
  SensorReading,
  UserRole,
  VisionCapture,
} from '../types/telemetry';
import {
  computeThesisMetrics,
  formatFullTimestamp,
  formatManilaDateTime,
  formatManilaTime,
  generateTelemetryCsv,
} from '../utils/telemetryLogic';

interface AlertsLogViewProps {
  readings: SensorReading[];
  captures: VisionCapture[];
  alerts: IncidentAlert[];
  auditLogs: AuditLogEntry[];
  viewMode: DashboardViewMode;
  userRole: UserRole;
  deviceStatus: import('../types/telemetry').StationDeviceStatus;
  simulation: boolean;
  showPrintSummary: boolean;
  setShowPrintSummary: (open: boolean) => void;
  onAcknowledgeAlert: (alertId: string) => void;
  sendingAlert: string | null;
  onDispatchNotification: (alertId: string, channel?: AlertDeliveryChannel) => void;
  onMarkNotificationAcknowledged: (alertId: string, notificationId: string) => void;
  onInspectCapture: (captureId: string) => void;
  onNotifyToast: (title: string, message: string) => void;
}

export const AlertsLogView: React.FC<AlertsLogViewProps> = ({
  readings,
  captures,
  alerts,
  auditLogs,
  viewMode,
  userRole,
  deviceStatus,
  simulation,
  showPrintSummary,
  setShowPrintSummary,
  onAcknowledgeAlert,
  sendingAlert,
  onDispatchNotification,
  onMarkNotificationAcknowledged,
  onInspectCapture,
  onNotifyToast,
}) => {
  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'critical' | 'warning' | 'observation'>('ALL');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [auditTab, setAuditTab] = useState<'ALL' | 'AUTH' | 'OPS'>('ALL');

  const isAdmin = userRole === 'ADMIN';
  const isEngineer = viewMode === 'engineer';
  const canReview = userRole === 'ADMIN' || userRole === 'PERSONNEL';

  const visibleAuditLogs = useMemo(() => {
    const AUTH_SET = new Set(['AUTH_LOGIN', 'AUTH_REGISTER', 'AUTH_LOGOUT']);
    return auditLogs
      .filter((entry) => {
        // Keep Log In / Log Out session history restricted to Admins
        if (!isAdmin && AUTH_SET.has(entry.action)) return false;
        if (isAdmin && auditTab === 'AUTH') return AUTH_SET.has(entry.action);
        if (isAdmin && auditTab === 'OPS') return !AUTH_SET.has(entry.action);
        return true;
      })
      .slice(0, isAdmin ? 30 : 12);
  }, [auditLogs, isAdmin, auditTab]);

  const thesisMetrics = useMemo(
    () => computeThesisMetrics(readings, captures, alerts),
    [readings, captures, alerts]
  );

  const filteredAlerts = useMemo(() => {
    return alerts.filter((alert) => (severityFilter === 'ALL' || alert.severity === severityFilter) &&
      inStationDateRange(alert.timestamp, from, through));
  }, [alerts, severityFilter, from, through]);

  const reportReadings = useMemo(() => [...readings].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp)), [readings]);
  const reportStart = reportReadings[0];
  const reportEnd = reportReadings.at(-1);
  const reportStations = [...new Set([...readings, ...captures, ...alerts].map((record) => record.station_id))].sort();
  const reportTide = useMemo(() => reportReadings
    .filter((reading) => reading.station_id === reportEnd?.station_id && Number.isFinite(reading.calibrated.water_level_cm))
    .map((reading) => ({ timestamp: Date.parse(reading.timestamp), depth: reading.calibrated.water_level_cm })), [reportReadings, reportEnd?.station_id]);
  const humanSightings = captures.filter((capture) => capture.human_detected).length;
  const damageSightings = captures.filter((capture) => capture.physical_damage_detected).length;
  const openAlertCount = alerts.filter((alert) => !alert.acknowledged).length;
  const handleExportCsv = () => {
    if (!isAdmin) return;
    const csv = generateTelemetryCsv(readings, captures, alerts);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    const stamp = new Date().toISOString().slice(0, 10);
    link.href = url;
    link.download = `rhizoguard_telemetry_evaluation_${stamp}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    onNotifyToast(
      'CSV Export Complete',
      `Exported ${readings.length} sensor logs, ${captures.length} AI captures, and ${alerts.length} alerts.`
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & One-Click Export Actions */}
      <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4 no-print">
        <div>
          <h1 className="page-heading">
            {isAdmin && isEngineer
              ? 'Alert operations'
              : userRole === 'PERSONNEL'
                ? 'Patrol alerts'
                : 'Alerts & Reports'}
          </h1>
          <p className="page-description mt-2">
            {isAdmin && isEngineer
              ? 'Review threshold events, dispatch status, and the station audit trail.'
              : 'Review open station alerts, verify sightings, and notify LGU responders.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {isAdmin && (
            <button
              type="button"
              onClick={handleExportCsv}
              className="secondary-action px-4 text-xs font-semibold"
            >
              <Download className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
              {isEngineer ? 'Export Telemetry & Detections (CSV)' : 'Download Data (CSV)'}
            </button>
          )}
          <button
            type="button"
            onClick={() => setShowPrintSummary(true)}
            className="primary-action inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <FileText className="h-4 w-4 shrink-0" />
            {isEngineer ? 'Printable LGU Incident Summary' : 'Printable LGU Report'}
          </button>
        </div>
      </div>

      {/* Thesis Evaluation Summary Strip (Admin Engineer View; Rangers see Patrol Alert Summary) */}
      {isAdmin && isEngineer ? (
        <section
          aria-label="Thesis Performance Evaluation Summary"
          className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3.5 no-print"
        >
          <div className="rounded-2xl estuarine-glass p-4">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Total Alerts
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-slate-900 dark:text-white">
              {thesisMetrics.totalAlerts}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {thesisMetrics.criticalAlerts} critical · {thesisMetrics.warningAlerts} warn
            </p>
          </div>

          <div className="rounded-2xl estuarine-glass p-4">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Readings with complete values
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
              {thesisMetrics.validReadingPercent === null ? 'No readings' : `${thesisMetrics.validReadingPercent.toFixed(1)}%`}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {thesisMetrics.validReadings} of {readings.length} received
            </p>
          </div>

          <div className="rounded-2xl estuarine-glass p-4">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Mean dispatch response
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-cyan-600 dark:text-cyan-400">
              {thesisMetrics.avgNotificationLatencyMs === null ? 'No attempts' : `${thesisMetrics.avgNotificationLatencyMs === null ? 'No attempts' : `${thesisMetrics.avgNotificationLatencyMs} ms`}`}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Includes failed provider attempts
            </p>
          </div>

          <div className="rounded-2xl estuarine-glass p-4">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Confirmed Threats
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-rose-600 dark:text-rose-400">
              {thesisMetrics.confirmedThreats}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              +{thesisMetrics.resolvedCount} resolved
            </p>
          </div>

          <div className="rounded-2xl estuarine-glass p-4">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              False Positives
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-amber-600 dark:text-amber-400">
              {thesisMetrics.falsePositives}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {thesisMetrics.unverifiedCount} pending review
            </p>
          </div>

          <div className="rounded-2xl estuarine-glass p-4">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Confirmed share of decided reviews
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-slate-900 dark:text-white">
              {thesisMetrics.reviewConfirmationPercent !== null
                ? `${thesisMetrics.reviewConfirmationPercent.toFixed(1)}%`
                : 'N/A'}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Confirmed or dismissed sightings
            </p>
          </div>
        </section>
      ) : (
        <section
          aria-label="Patrol Alert Summary"
          className="grid grid-cols-1 sm:grid-cols-3 gap-4 no-print"
        >
          <div className="rounded-2xl estuarine-glass p-4 flex items-center justify-between">
            <div>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Active Alerts Needing Check
              </span>
              <p className="mt-1 text-2xl font-bold font-mono text-slate-900 dark:text-white">
                {alerts.filter((a) => !a.acknowledged).length}
              </p>
            </div>
            <ShieldAlert className="h-7 w-7 text-rose-500/80" />
          </div>
          <div className="rounded-2xl estuarine-glass p-4 flex items-center justify-between">
            <div>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Confirmed by LGU Rangers
              </span>
              <p className="mt-1 text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
                {thesisMetrics.confirmedThreats}
              </p>
            </div>
            <CheckCircle2 className="h-7 w-7 text-emerald-500/80" />
          </div>
          <div className="rounded-2xl estuarine-glass p-4 flex items-center justify-between">
            <div>
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Total Logged Incidents
              </span>
              <p className="mt-1 text-2xl font-bold font-mono text-cyan-600 dark:text-cyan-400">
                {thesisMetrics.totalAlerts}
              </p>
            </div>
            <FileText className="h-7 w-7 text-cyan-500/80" />
          </div>
        </section>
      )}

      {/* Severity Filter Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 no-print">
        <div
          className="inline-flex flex-wrap items-center gap-1 rounded-xl bg-white/80 dark:bg-[#0E262E] p-1 border border-emerald-900/10 dark:border-teal-400/20 shadow-xs"
          role="group"
          aria-label="Filter alerts by severity"
        >
          {(
            [
              { id: 'ALL', fieldLabel: `All (${alerts.length})`, engLabel: `All (${alerts.length})` },
              { id: 'critical', fieldLabel: 'Urgent', engLabel: 'Critical' },
              { id: 'warning', fieldLabel: 'Needs Attention', engLabel: 'Warning' },
              { id: 'observation', fieldLabel: 'Observations', engLabel: 'Observation' },
            ] as const
          ).map((sev) => (
            <button
              key={sev.id}
              type="button"
              onClick={() => setSeverityFilter(sev.id)}
              aria-pressed={severityFilter === sev.id}
              className="control-option px-3 text-xs font-semibold"
            >
              {isEngineer ? sev.engLabel : sev.fieldLabel}
            </button>
          ))}
        </div>
        <RecordDateFilter from={from} through={through} onFrom={setFrom} onThrough={setThrough} />
        {!canReview && (
          <span className="text-xs font-medium text-amber-700 dark:text-amber-300">
            Ranger or Admin access required to acknowledge alerts.
          </span>
        )}
      </div>

      {/* Chronological Alert Cards with Bold Color-Coded Left Accent Stripe */}
      <div className="space-y-3.5 no-print">
        {filteredAlerts.length === 0 ? (
          <div className="rounded-2xl estuarine-glass p-10 text-center">
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              No incidents recorded for this filter
            </p>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              No alerts match the selected severity.
            </p>
          </div>
        ) : (
          prioritizeAlerts(filteredAlerts).map(({ alert, heading }) => {
            const isCritical = alert.severity === 'critical';
            const isObservation = alert.severity === 'observation';
            const latestNotif = alert.notifications[0];
            return (
              <React.Fragment key={alert.id}>
                {heading && <h2 className="section-heading pt-2">{heading}</h2>}
              <article
                data-severity={alert.severity}
                className="alert-card estuarine-glass p-4 sm:p-5 flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4"
              >
                <div className="flex items-start gap-3.5 flex-1">
                  <div
                    className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                      isCritical
                        ? 'bg-rose-100 text-rose-600 dark:bg-rose-500/20 dark:text-rose-400'
                        : isObservation
                          ? 'bg-cyan-100 text-cyan-700 dark:bg-cyan-500/20 dark:text-cyan-300'
                          : 'bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400'
                    }`}
                  >
                    {isCritical ? (
                      <ShieldAlert className="h-5 w-5" />
                    ) : isObservation ? (
                      <Camera className="h-5 w-5" />
                    ) : (
                      <AlertTriangle className="h-5 w-5" />
                    )}
                  </div>

                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-0.5 font-semibold ${
                          isCritical
                            ? 'bg-rose-100 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300'
                            : isObservation
                              ? 'bg-cyan-100 text-cyan-800 dark:bg-cyan-500/20 dark:text-cyan-300'
                              : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                        }`}
                      >
                        {isEngineer
                          ? isCritical
                            ? 'Critical'
                            : isObservation
                              ? 'Observation'
                              : 'Warning'
                          : isCritical
                            ? 'Urgent Alert'
                            : isObservation
                              ? 'Observation'
                              : 'Needs Attention'}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {alert.station_id} · {formatFullTimestamp(alert.timestamp)} PHT
                      </span>
                      <span className="text-slate-400">·</span>
                      <span
                        className={`font-medium ${
                          alert.acknowledged
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {alert.acknowledged ? 'Checked by Ranger' : 'Waiting for Check'}
                      </span>
                    </div>

                    <h3 className="text-base font-bold text-slate-900 dark:text-slate-100">
                      {alert.title}
                    </h3>
                    <p className="text-xs sm:text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                      {alert.description}
                    </p>
                    <p className="text-xs text-[var(--muted)]"><strong>Next action</strong> · {recommendedAlertAction(alert)}</p>

                    <div className="pt-2 border-t border-slate-100 dark:border-teal-400/10 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <span>
                        LGU dispatch: <strong>{notificationSummary(alert.notifications)}</strong>
                      </span>
                      {isEngineer && latestNotif && (
                        <>
                          <span className="font-mono">
                            Delivery: <strong className="text-emerald-600 dark:text-emerald-400">{latestNotif.status}</strong>
                          </span>
                          <span className="font-mono">
                            Dispatch response <strong>{latestNotif.latency_ms} ms</strong> ({(latestNotif.latency_ms / 1000).toFixed(2)}s)
                          </span>
                          {latestNotif.status !== 'Acknowledged' && latestNotif.status !== 'Failed' && canReview && (
                            <button
                              type="button"
                              onClick={() =>
                                onMarkNotificationAcknowledged(alert.id, latestNotif.id)
                              }
                              className="text-cyan-700 dark:text-cyan-300 underline hover:no-underline font-mono"
                            >
                              Mark LGU Receipt Acknowledged
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0 pl-13 lg:pl-0">
                  {!alert.acknowledged && canReview && (
                    <button
                      type="button"
                      onClick={() => onAcknowledgeAlert(alert.id)}
                      className="primary-action inline-flex items-center gap-1.5 rounded-xl px-4 py-2.5 text-xs font-semibold whitespace-nowrap min-h-[42px]"
                    >
                      <Check className="h-4 w-4" />
                      {isEngineer ? 'Acknowledge' : 'Mark as Checked'}
                    </button>
                  )}
                  {alert.capture_id && (
                    <button
                      type="button"
                      onClick={() => onInspectCapture(alert.capture_id!)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-4 py-2.5 text-xs font-semibold text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/40 transition-colors whitespace-nowrap min-h-[42px]"
                    >
                      <Camera className="h-4 w-4" />
                      {isEngineer ? 'Inspect Capture' : 'See Photo'}
                    </button>
                  )}
                  {canReview && (
                    <>
                    <button
                      type="button"
                      disabled={Boolean(sendingAlert)}
                      onClick={() => onDispatchNotification(alert.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3.5 py-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-teal-950/50 transition-colors whitespace-nowrap min-h-[42px]"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {sendingAlert === alert.id ? 'Sending…' : 'Notify LGU'}
                    </button>
                    <button type="button" disabled={Boolean(sendingAlert)} className="secondary-action px-3 text-xs font-semibold"
                      onClick={() => onDispatchNotification(alert.id, 'SMS')}>Send SMS</button>
                    <button type="button" disabled={Boolean(sendingAlert)} className="secondary-action px-3 text-xs font-semibold"
                      onClick={() => onDispatchNotification(alert.id, 'Email')}>Send email</button>
                    </>
                  )}
                </div>
              </article>
              </React.Fragment>
            );
          })
        )}
      </div>

      {/* Audit Log Section */}
      <section aria-label="System Audit Log" className="rounded-2xl estuarine-glass p-5 space-y-3 no-print">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Audit Log (Asia/Manila)
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              {isAdmin
                ? 'Tracks Admin and Ranger log ins & log outs (with date and timestamp), photo edits/uploads, threshold updates, and verifications.'
                : 'Tracks ranger verifications, plant uploads, and alert acknowledgements.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {isAdmin && (
              <div className="flex items-center gap-1.5">
                {(
                  [
                    { id: 'ALL', label: 'All Activity' },
                    { id: 'AUTH', label: 'Log Ins & Log Outs' },
                    { id: 'OPS', label: 'Uploads & Ops' },
                  ] as const
                ).map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    onClick={() => setAuditTab(t.id)}
                    aria-pressed={auditTab === t.id}
                    className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition-colors ${
                      auditTab === t.id
                        ? 'bg-emerald-600 text-white border-emerald-600'
                        : 'bg-white dark:bg-[#07171C] text-slate-600 dark:text-slate-300 border-slate-200 dark:border-teal-400/20'
                    }`}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            )}
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400">
              {visibleAuditLogs.length} shown
            </span>
          </div>
        </div>
        <div className="table-scroll" tabIndex={0} role="region" aria-label="Scrollable system audit log">
          <table className="field-table">
            <thead className="bg-slate-100/90 dark:bg-[#081A20] text-slate-700 dark:text-slate-300 font-semibold">
              <tr>
                <th className="px-3 py-2">Date &amp; Time (PHT)</th>
                <th className="px-3 py-2">User</th>
                <th className="px-3 py-2">Role</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Details</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200/70 dark:divide-teal-400/10">
              {visibleAuditLogs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="px-3 py-4 text-center text-slate-500 dark:text-slate-400">
                    No matching audit entries recorded yet.
                  </td>
                </tr>
              ) : (
                visibleAuditLogs.map((entry) => {
                  const dt = formatManilaDateTime(entry.timestamp);
                  return (
                    <tr key={entry.id}>
                      <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-600 dark:text-slate-300">
                        {dt.full}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap text-slate-800 dark:text-slate-200">
                        <span className="font-semibold">{entry.actor_name || entry.actor_role}</span>
                        {entry.actor_username && (
                          <span className="ml-1 font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            ({entry.actor_username})
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                        {entry.actor_role}
                      </td>
                      <td className="px-3 py-2 font-mono text-slate-800 dark:text-slate-200">
                        {entry.action}
                      </td>
                      <td className="px-3 py-2 text-slate-600 dark:text-slate-300">
                        {entry.details}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* Printable LGU Incident & Thesis Evaluation Summary Modal (Mobile Stacked Cleanly) */}
      {showPrintSummary && (
        <DashboardDialog titleId="printable-summary-title" onClose={() => setShowPrintSummary(false)} width="max-w-4xl p-5 sm:p-8" printable>
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 border-b border-slate-200 pb-4">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wider text-emerald-700 font-bold">
                  RhizoGuard · Environmental monitoring
                </p>
                <h3 id="printable-summary-title" className="text-lg sm:text-xl font-bold text-slate-900 mt-1">
                  LGU Environmental Monitoring Report
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 font-mono">
                  Tawsan Mangrove Forest Ecopark · {reportStations.join(', ') || 'No station records'} · Prepared {formatFullTimestamp(new Date().toISOString())} PHT
                </p>
              </div>
              <div className="flex items-center gap-2 no-print shrink-0">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="primary-action inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold whitespace-nowrap shrink-0 min-h-[40px]"
                >
                  <Printer className="h-4 w-4 shrink-0" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowPrintSummary(false)}
                  aria-label="Close printable summary"
                  data-dialog-focus
                  className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 min-h-[40px] min-w-[40px] flex items-center justify-center"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <section className="report-summary mt-5 border-b border-slate-200 pb-4 space-y-3">
              <h4 className="text-base font-semibold">Operational summary</h4>
              <p className="text-xs">
                {reportStart && reportEnd ? `Reporting period ${formatFullTimestamp(reportStart.timestamp)} to ${formatFullTimestamp(reportEnd.timestamp)} PHT` : 'Reporting period unavailable'}
                {' · '}{simulation ? 'Simulation data' : 'Station telemetry'}
              </p>
              <dl className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-sm">
                <div><dt className="text-xs text-slate-600">Open alerts</dt><dd className="font-semibold">{openAlertCount}</dd></div>
                <div><dt className="text-xs text-slate-600">Human activity sightings</dt><dd className="font-semibold">{humanSightings}</dd></div>
                <div><dt className="text-xs text-slate-600">Physical damage sightings</dt><dd className="font-semibold">{damageSightings}</dd></div>
                <div><dt className="text-xs text-slate-600">Gateway status · {deviceStatus.device_id}</dt><dd className="font-semibold">{deviceStatus.status === 'ONLINE' ? 'Online' : 'Offline'}</dd></div>
              </dl>
              {reportEnd && (
                <div className="text-xs">
                  <h5 className="font-semibold mb-1">Latest recorded water conditions · {reportEnd.station_id}</h5>
                  <p>{reportEnd.calibrated.ph.toFixed(2)} pH · {reportEnd.calibrated.salinity_ppt.toFixed(1)} ppt · {reportEnd.calibrated.water_temp_c.toFixed(1)} °C · {reportEnd.calibrated.water_level_cm.toFixed(1)} cm</p>
                </div>
              )}
              <p className="text-xs"><strong>Recommended follow-up</strong> · {openAlertCount ? 'Verify open alerts and record field findings in the incident log.' : 'Continue routine checks and compare new station readings with the reporting period.'}</p>
            </section>
            {reportTide.length >= 2 && (
              <figure className="report-water-chart mt-5 space-y-1">
                <figcaption className="text-sm font-semibold text-slate-900">Recorded tide depth (cm) · {reportEnd?.station_id}</figcaption>
                <div className="h-32 w-full">
                  <ResponsiveContainer width="100%" height="100%" minWidth={0}>
                    <LineChart data={reportTide} margin={{ left: 0, right: 24, top: 8, bottom: 4 }}>
                      <CartesianGrid vertical={false} stroke="#d6dfd9" />
                      <XAxis type="number" dataKey="timestamp" domain={['dataMin', 'dataMax']} minTickGap={24}
                        tick={{ fontSize: 10, fill: '#435850' }} tickFormatter={(time) => formatManilaTime(new Date(time).toISOString())} />
                      <YAxis width={34} tickCount={4} tick={{ fontSize: 10, fill: '#435850' }} />
                      <Line dataKey="depth" stroke="#205f6b" strokeWidth={2} dot={false} isAnimationActive={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
                <p className="text-[11px] text-slate-600">Station readings during the reporting period · PHT</p>
              </figure>
            )}
            <div className="mt-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Total Logged Alerts</span>
                <p className="text-2xl font-bold font-mono text-slate-900 mt-1">
                  {thesisMetrics.totalAlerts}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Readings with complete values</span>
                <p className="text-2xl font-bold font-mono text-emerald-700 mt-1">
                  {thesisMetrics.validReadingPercent === null ? 'No readings' : `${thesisMetrics.validReadingPercent.toFixed(1)}%`}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Mean dispatch response</span>
                <p className="text-2xl font-bold font-mono text-cyan-700 mt-1">
                  {thesisMetrics.avgNotificationLatencyMs} ms
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Confirmed threats</span>
                <p className="text-2xl font-bold font-mono text-rose-700 mt-1">
                  {thesisMetrics.confirmedThreats + thesisMetrics.resolvedCount}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">False Positives</span>
                <p className="text-2xl font-bold font-mono text-amber-700 mt-1">
                  {thesisMetrics.falsePositives}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Confirmed share of decided reviews</span>
                <p className="text-2xl font-bold font-mono text-slate-900 mt-1">
                  {thesisMetrics.reviewConfirmationPercent !== null
                    ? `${thesisMetrics.reviewConfirmationPercent.toFixed(1)}%`
                    : 'Pending Review'}
                </p>
              </div>
            </div>

            <div className="mt-6">
              <h4 className="text-sm font-bold text-slate-900 mb-2">
                Incident &amp; LGU Dispatch Log
              </h4>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-slate-700 font-semibold">
                    <tr>
                      <th className="px-3 py-2.5">Timestamp</th>
                      <th className="px-3 py-2.5">Incident</th>
                      <th className="px-3 py-2.5">Severity</th>
                      <th className="px-3 py-2.5">LGU Delivery</th>
                      <th className="px-3 py-2.5 text-right">Latency</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {alerts.map((a) => {
                      const n = a.notifications[0];
                      return (
                        <tr key={a.id}>
                          <td className="px-3 py-2 font-mono whitespace-nowrap">
                            {formatFullTimestamp(a.timestamp)}
                          </td>
                          <td className="px-3 py-2 font-medium">{a.title}</td>
                          <td className="px-3 py-2 uppercase font-mono">{a.severity}</td>
                          <td className="px-3 py-2 font-mono">{notificationSummary(a.notifications)}</td>
                          <td className="px-3 py-2 font-mono text-right whitespace-nowrap">
                            {n ? `${n.latency_ms} ms` : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
            <section className="report-approval mt-8 grid grid-cols-2 gap-6 text-xs text-slate-600" aria-label="Report review">
              <p className="border-t border-slate-400 pt-2">Prepared by · Name, signature and date</p>
              <p className="border-t border-slate-400 pt-2">Reviewed by · Name, signature and date</p>
            </section>
        </DashboardDialog>
      )}
    </div>
  );
};
