import React from 'react';
import { AlertTriangle, CheckCircle2, Info, ShieldAlert, X } from 'lucide-react';
import type { ToastNotification } from '../types/telemetry';

interface ToastContainerProps {
  toasts: ToastNotification[];
  onDismiss: (id: string) => void;
}

export const ToastContainer: React.FC<ToastContainerProps> = ({ toasts, onDismiss }) => {
  if (toasts.length === 0) return null;

  return (
    <div
      className="fixed top-4 right-4 z-50 flex w-[calc(100%-2rem)] max-w-sm flex-col gap-2.5 no-print"
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const isCritical = toast.severity === 'critical';
        const isWarning = toast.severity === 'warning';
        const isSuccess = toast.severity === 'success';

        const borderTone = isCritical
          ? 'border-red-500/50 bg-white dark:bg-[#190B0E]/95'
          : isWarning
            ? 'border-amber-500/50 bg-white dark:bg-[#1A1409]/95'
            : isSuccess
              ? 'border-emerald-500/50 bg-white dark:bg-[#091A15]/95'
              : 'border-cyan-500/40 bg-white dark:bg-[#0D2129]/95';

        return (
          <div
            key={toast.id}
            role="alert"
            className={`flex items-start gap-3 rounded-xl border p-3.5 shadow-xl backdrop-blur-md transition-all ${borderTone}`}
          >
            <div className="mt-0.5 shrink-0">
              {isCritical ? (
                <ShieldAlert className="h-5 w-5 text-red-500" />
              ) : isWarning ? (
                <AlertTriangle className="h-5 w-5 text-amber-500" />
              ) : isSuccess ? (
                <CheckCircle2 className="h-5 w-5 text-emerald-500" />
              ) : (
                <Info className="h-5 w-5 text-cyan-500" />
              )}
            </div>
            <div className="min-w-0 flex-1">
              <p className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                {toast.title}
              </p>
              <p className="mt-0.5 text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                {toast.message}
              </p>
            </div>
            <button
              type="button"
              onClick={() => onDismiss(toast.id)}
              aria-label={`Dismiss ${toast.title}`}
              className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-white/10 dark:hover:text-white"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        );
      })}
    </div>
  );
};
