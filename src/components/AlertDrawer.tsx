import React from 'react';
import {
  AlertTriangle,
  Camera,
  Check,
  ExternalLink,
  Send,
  ShieldAlert,
  X,
} from 'lucide-react';
import type { IncidentAlert, UserRole } from '../types/telemetry';
import { formatFullTimestamp } from '../utils/telemetryLogic';

interface AlertDrawerProps {
  open: boolean;
  onClose: () => void;
  alerts: IncidentAlert[];
  userRole: UserRole;
  onAcknowledgeAlert: (alertId: string) => void;
  onDispatchNotification: (alertId: string) => void;
  onInspectCapture: (captureId: string) => void;
  onNavigateToAlertsPage: () => void;
}

export const AlertDrawer: React.FC<AlertDrawerProps> = ({
  open,
  onClose,
  alerts,
  userRole,
  onAcknowledgeAlert,
  onDispatchNotification,
  onInspectCapture,
  onNavigateToAlertsPage,
}) => {
  if (!open) return null;

  const unackCount = alerts.filter((a) => !a.acknowledged).length;
  const canReview = userRole === 'ADMIN' || userRole === 'PERSONNEL';

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/55 backdrop-blur-xs no-print"
      role="dialog"
      aria-modal="true"
      aria-labelledby="alert-drawer-title"
    >
      <div className="flex h-full w-full max-w-md flex-col bg-[#F4F8F7] dark:bg-[#07161C] border-l border-slate-200 dark:border-teal-400/20 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 dark:border-teal-400/15 px-5 py-4">
          <div>
            <h2
              id="alert-drawer-title"
              className="text-base font-semibold text-slate-900 dark:text-slate-100"
            >
              Incident &amp; Alert Drawer
            </h2>
            <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-400 font-mono">
              {unackCount} unacknowledged · {alerts.length} total logged
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close incident drawer"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200/70 dark:text-slate-300 dark:hover:bg-white/10"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {alerts.length === 0 ? (
            <div className="rounded-xl estuarine-glass p-8 text-center">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                All parameters nominal
              </p>
              <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
                No threshold breaches or visual indicator alerts recorded yet.
              </p>
            </div>
          ) : (
            alerts.slice(0, 12).map((alert) => {
              const isCritical = alert.severity === 'critical';
              const isObservation = alert.severity === 'observation';
              const latestNotif = alert.notifications[0];

              return (
                <div
                  key={alert.id}
                  className="rounded-xl estuarine-glass p-4 transition-colors"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 text-xs font-medium">
                      {isCritical ? (
                        <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400">
                          <ShieldAlert className="h-3.5 w-3.5" />
                          Critical
                        </span>
                      ) : isObservation ? (
                        <span className="inline-flex items-center gap-1 text-cyan-700 dark:text-cyan-300">
                          <Camera className="h-3.5 w-3.5" />
                          Observation
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 text-amber-600 dark:text-amber-400">
                          <AlertTriangle className="h-3.5 w-3.5" />
                          Warning
                        </span>
                      )}
                      <span className="text-slate-400">·</span>
                      <span className="font-mono text-slate-500 dark:text-slate-400">
                        {formatFullTimestamp(alert.timestamp)}
                      </span>
                    </div>
                    <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                      {alert.acknowledged ? 'Acknowledged' : 'Open'}
                    </span>
                  </div>

                  <h3 className="mt-2 text-sm font-semibold text-slate-900 dark:text-slate-100">
                    {alert.title}
                  </h3>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                    {alert.description}
                  </p>

                  {latestNotif && (
                    <div className="mt-2.5 flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 border-t border-slate-200/80 dark:border-teal-400/10 pt-2">
                      <span>LGU: {latestNotif.status}</span>
                      <span>Latency: {latestNotif.latency_ms} ms</span>
                    </div>
                  )}

                  <div className="mt-3 flex flex-wrap items-center gap-2">
                    {!alert.acknowledged && canReview && (
                      <button
                        type="button"
                        onClick={() => onAcknowledgeAlert(alert.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
                      >
                        <Check className="h-3.5 w-3.5" />
                        Mark as Checked
                      </button>
                    )}
                    {canReview && (
                      <button
                        type="button"
                        onClick={() => onDispatchNotification(alert.id)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3 py-1.5 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/60 transition-colors"
                      >
                        <Send className="h-3.5 w-3.5" />
                        Notify LGU
                      </button>
                    )}
                    {alert.capture_id && (
                      <button
                        type="button"
                        onClick={() => {
                          onInspectCapture(alert.capture_id!);
                          onClose();
                        }}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 dark:border-teal-400/25 px-3 py-1.5 text-xs font-medium text-cyan-700 dark:text-cyan-300 hover:bg-cyan-50 dark:hover:bg-cyan-950/40 transition-colors"
                      >
                        <ExternalLink className="h-3.5 w-3.5" />
                        See Photo
                      </button>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>

        <div className="border-t border-slate-200 dark:border-teal-400/15 p-4">
          <button
            type="button"
            onClick={() => {
              onNavigateToAlertsPage();
              onClose();
            }}
            className="w-full rounded-xl bg-slate-900 dark:bg-emerald-600 py-2.5 text-sm font-medium text-white hover:bg-slate-800 dark:hover:bg-emerald-500 transition-colors"
          >
            Open Full Alerts & Thesis Evaluation Log
          </button>
        </div>
      </div>
    </div>
  );
};
