import React, { useMemo, useState } from 'react';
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
import type { DashboardViewMode } from '../services/dataService';
import type {
  IncidentAlert,
  SensorReading,
  VisionCapture,
} from '../types/telemetry';
import {
  computeThesisMetrics,
  formatFullTimestamp,
  generateTelemetryCsv,
} from '../utils/telemetryLogic';

interface AlertsLogViewProps {
  readings: SensorReading[];
  captures: VisionCapture[];
  alerts: IncidentAlert[];
  viewMode: DashboardViewMode;
  onAcknowledgeAlert: (alertId: string) => void;
  onDispatchNotification: (alertId: string) => void;
  onMarkNotificationAcknowledged: (alertId: string, notificationId: string) => void;
  onInspectCapture: (captureId: string) => void;
  onNotifyToast: (title: string, message: string) => void;
}

export const AlertsLogView: React.FC<AlertsLogViewProps> = ({
  readings,
  captures,
  alerts,
  viewMode,
  onAcknowledgeAlert,
  onDispatchNotification,
  onMarkNotificationAcknowledged,
  onInspectCapture,
  onNotifyToast,
}) => {
  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'critical' | 'warning'>('ALL');
  const [showPrintSummary, setShowPrintSummary] = useState(false);

  const isEngineer = viewMode === 'engineer';

  const thesisMetrics = useMemo(
    () => computeThesisMetrics(readings, captures, alerts),
    [readings, captures, alerts]
  );

  const filteredAlerts = useMemo(() => {
    if (severityFilter === 'ALL') return alerts;
    return alerts.filter((a) => a.severity === severityFilter);
  }, [alerts, severityFilter]);

  const handleExportCsv = () => {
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
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            {isEngineer ? 'Alerts, LGU Notifications & Thesis Evaluation Log' : 'Alerts & Reports'}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {isEngineer
              ? 'Track automated threshold breaches, LGU webhook/SMS latency, and true-positive evaluation metrics.'
              : 'Review shoreline alerts sent to MENRO & Bantay Dagat, mark them checked, or download reports.'}
          </p>
        </div>

        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#0E262E] px-4 py-2.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-teal-950/60 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <Download className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
            {isEngineer ? 'Export Telemetry & Detections (CSV)' : 'Download Data (CSV)'}
          </button>
          <button
            type="button"
            onClick={() => setShowPrintSummary(true)}
            className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <FileText className="h-4 w-4 shrink-0" />
            {isEngineer ? 'Printable LGU Incident Summary' : 'Printable LGU Report'}
          </button>
        </div>
      </div>

      {/* Thesis Evaluation Summary Strip (Always shown in Engineer View; concise summary in Field View) */}
      {isEngineer ? (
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
              Sensor Uptime
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-emerald-600 dark:text-emerald-400">
              {thesisMetrics.sensorUptimePercent.toFixed(1)}%
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {readings.length} valid packets
            </p>
          </div>

          <div className="rounded-2xl estuarine-glass p-4">
            <span className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Avg LGU Latency
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-cyan-600 dark:text-cyan-400">
              {thesisMetrics.avgNotificationLatencyMs} ms
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              {(thesisMetrics.avgNotificationLatencyMs / 1000).toFixed(2)} s mean dispatch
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
              AI Precision
            </span>
            <p className="mt-1.5 text-2xl font-bold font-mono text-slate-900 dark:text-white">
              {thesisMetrics.aiPrecisionPercent !== null
                ? `${thesisMetrics.aiPrecisionPercent.toFixed(1)}%`
                : 'N/A'}
            </p>
            <p className="mt-0.5 text-[11px] font-mono text-slate-500 dark:text-slate-400">
              Verified ground-truth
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
                {thesisMetrics.confirmedThreats + thesisMetrics.resolvedCount}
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
          className="inline-flex items-center gap-1 rounded-xl bg-white/80 dark:bg-[#0E262E] p-1 border border-emerald-900/10 dark:border-teal-400/20 shadow-xs"
          role="group"
          aria-label="Filter alerts by severity"
        >
          {(
            [
              { id: 'ALL', fieldLabel: `All (${alerts.length})`, engLabel: `All (${alerts.length})` },
              { id: 'critical', fieldLabel: 'Urgent', engLabel: 'Critical' },
              { id: 'warning', fieldLabel: 'Needs Attention', engLabel: 'Warning' },
            ] as const
          ).map((sev) => (
            <button
              key={sev.id}
              type="button"
              onClick={() => setSeverityFilter(sev.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                severityFilter === sev.id
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {isEngineer ? sev.engLabel : sev.fieldLabel}
            </button>
          ))}
        </div>
      </div>

      {/* Chronological Alert Cards with Bold Color-Coded Left Accent Stripe */}
      <div className="space-y-3.5 no-print">
        {filteredAlerts.length === 0 ? (
          <div className="rounded-2xl estuarine-glass p-10 text-center">
            <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
              No incidents recorded for this filter
            </p>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
              Everything is calm. Simulate a water shift or sighting in Device &amp; Setup to test notifications.
            </p>
          </div>
        ) : (
          filteredAlerts.map((alert) => {
            const isCritical = alert.severity === 'critical';
            const latestNotif = alert.notifications[0];
            const stripeClass = isCritical
              ? 'border-l-4 border-l-rose-500'
              : 'border-l-4 border-l-amber-500';

            return (
              <article
                key={alert.id}
                className={`rounded-2xl estuarine-glass p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 ${stripeClass}`}
              >
                <div className="flex items-start gap-3.5 flex-1">
                  <div
                    className={`mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                      isCritical
                        ? 'bg-rose-100 text-rose-600 dark:bg-rose-500/20 dark:text-rose-400'
                        : 'bg-amber-100 text-amber-600 dark:bg-amber-500/20 dark:text-amber-400'
                    }`}
                  >
                    {isCritical ? (
                      <ShieldAlert className="h-5 w-5" />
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
                            : 'bg-amber-100 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                        }`}
                      >
                        {isEngineer
                          ? isCritical
                            ? 'Critical'
                            : 'Warning'
                          : isCritical
                            ? 'Urgent Alert'
                            : 'Needs Attention'}
                      </span>
                      <span className="text-slate-500 dark:text-slate-400">
                        {formatFullTimestamp(alert.timestamp)}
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

                    <div className="pt-2 border-t border-slate-100 dark:border-teal-400/10 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600 dark:text-slate-300">
                      <span>
                        Notified: <strong>Sent to MENRO &amp; Bantay Dagat</strong>
                      </span>
                      {isEngineer && latestNotif && (
                        <>
                          <span className="font-mono">
                            Delivery: <strong className="text-emerald-600 dark:text-emerald-400">{latestNotif.status}</strong>
                          </span>
                          <span className="font-mono">
                            Latency: <strong>{latestNotif.latency_ms} ms</strong> ({(latestNotif.latency_ms / 1000).toFixed(2)}s)
                          </span>
                          {latestNotif.status !== 'Acknowledged' && (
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
                  {!alert.acknowledged && (
                    <button
                      type="button"
                      onClick={() => onAcknowledgeAlert(alert.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap min-h-[42px]"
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
                  {isEngineer && (
                    <button
                      type="button"
                      onClick={() => onDispatchNotification(alert.id)}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3.5 py-2.5 text-xs font-medium text-slate-800 dark:text-slate-100 hover:bg-slate-100 dark:hover:bg-teal-950/50 transition-colors whitespace-nowrap min-h-[42px]"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Resend Webhook
                    </button>
                  )}
                </div>
              </article>
            );
          })
        )}
      </div>

      {/* Printable LGU Incident & Thesis Evaluation Summary Modal (Mobile Stacked Cleanly) */}
      {showPrintSummary && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-6"
          role="dialog"
          aria-modal="true"
          aria-labelledby="printable-summary-title"
        >
          <div className="print-only-container w-full max-w-4xl max-h-[92vh] overflow-y-auto rounded-2xl bg-white text-slate-900 border border-slate-300 shadow-2xl p-5 sm:p-8">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 border-b border-slate-200 pb-4">
              <div className="min-w-0">
                <p className="text-xs uppercase tracking-wider text-emerald-700 font-bold">
                  RhizoGuard Official Telemetry &amp; Evaluation Report
                </p>
                <h3 id="printable-summary-title" className="text-lg sm:text-xl font-bold text-slate-900 mt-1">
                  LGU Incident &amp; Thesis Evaluation Summary
                </h3>
                <p className="text-xs text-slate-600 mt-0.5 font-mono">
                  Site: Tawsan Mangrove Forest Ecopark · Station: RHIZO-STN-01 · Species: Rhizophora apiculata · {new Date().toLocaleString()}
                </p>
              </div>
              <div className="flex items-center gap-2 no-print shrink-0">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
                >
                  <Printer className="h-4 w-4 shrink-0" />
                  Print / Save PDF
                </button>
                <button
                  type="button"
                  onClick={() => setShowPrintSummary(false)}
                  aria-label="Close printable summary"
                  className="rounded-xl p-2 text-slate-500 hover:bg-slate-100 hover:text-slate-900 min-h-[40px] min-w-[40px] flex items-center justify-center"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Total Logged Alerts</span>
                <p className="text-2xl font-bold font-mono text-slate-900 mt-1">
                  {thesisMetrics.totalAlerts}
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Telemetry Sensor Uptime</span>
                <p className="text-2xl font-bold font-mono text-emerald-700 mt-1">
                  {thesisMetrics.sensorUptimePercent.toFixed(1)}%
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Mean Notification Latency</span>
                <p className="text-2xl font-bold font-mono text-cyan-700 mt-1">
                  {thesisMetrics.avgNotificationLatencyMs} ms
                </p>
              </div>
              <div className="rounded-xl border border-slate-200 p-4">
                <span className="text-xs font-medium text-slate-500">Confirmed Threats (+Resolved)</span>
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
                <span className="text-xs font-medium text-slate-500">Verified AI Precision</span>
                <p className="text-2xl font-bold font-mono text-slate-900 mt-1">
                  {thesisMetrics.aiPrecisionPercent !== null
                    ? `${thesisMetrics.aiPrecisionPercent.toFixed(1)}%`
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
                          <td className="px-3 py-2 font-mono">{n?.status ?? 'Pending'}</td>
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
          </div>
        </div>
      )}
    </div>
  );
};
