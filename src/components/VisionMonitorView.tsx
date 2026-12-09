import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  ShieldAlert,
  Sparkles,
  X,
} from 'lucide-react';
import type { DashboardViewMode } from '../services/dataService';
import { runAiAssessment } from '../services/aiClient';
import type {
  AiAnalysisResult,
  AiProviderTarget,
  VerificationStatus,
  VisionCapture,
  VisionCategoryFilter,
} from '../types/telemetry';
import {
  filterVisionCaptures,
  formatFullTimestamp,
  formatHealthStatusLabel,
  getCertaintyLabel,
  getPlainVerificationLabel,
  getRecommendedAction,
} from '../utils/telemetryLogic';
import { VisionBoundingBoxOverlay } from './VisionBoundingBoxOverlay';

interface VisionMonitorViewProps {
  captures: VisionCapture[];
  selectedCapture: VisionCapture | null;
  viewMode: DashboardViewMode;
  onSelectCapture: (capture: VisionCapture | null) => void;
  onUpdateVerification: (
    captureId: string,
    status: VerificationStatus,
    notes?: string
  ) => void;
}

const FILTER_TABS: Array<{ id: VisionCategoryFilter; fieldLabel: string; engineerLabel: string }> = [
  { id: 'ALL', fieldLabel: 'All Photos', engineerLabel: 'All Captures' },
  { id: 'CANOPY_HEALTH', fieldLabel: 'Leaf & Tree Health', engineerLabel: 'Canopy & Leaf Health' },
  { id: 'HUMAN_PRESENCE', fieldLabel: 'Human Activity', engineerLabel: 'Human Presence' },
  { id: 'PHYSICAL_DAMAGE', fieldLabel: 'Broken Branches', engineerLabel: 'Physical Damage' },
];

const VERIFICATION_OPTIONS: Array<{ value: VerificationStatus; fieldLabel: string }> = [
  { value: 'Unverified', fieldLabel: 'Needs Ranger Review' },
  { value: 'Confirmed Threat', fieldLabel: 'Confirmed by LGU' },
  { value: 'False Positive', fieldLabel: 'False Alarm' },
  { value: 'Resolved', fieldLabel: 'Resolved' },
];

export const VisionMonitorView: React.FC<VisionMonitorViewProps> = ({
  captures,
  selectedCapture,
  viewMode,
  onSelectCapture,
  onUpdateVerification,
}) => {
  const [activeFilter, setActiveFilter] = useState<VisionCategoryFilter>('ALL');
  const [modalShowBoxes, setModalShowBoxes] = useState(true);
  const [notesDraft, setNotesDraft] = useState('');
  const [aiProvider, setAiProvider] = useState<AiProviderTarget>('gpt-astra');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiAnalysisResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  const isEngineer = viewMode === 'engineer';

  const filteredCaptures = useMemo(
    () => filterVisionCaptures(captures, activeFilter),
    [captures, activeFilter]
  );

  const openModal = (capture: VisionCapture) => {
    setNotesDraft(capture.verification_notes ?? '');
    setModalShowBoxes(true);
    setAiResult(null);
    setAiError(null);
    onSelectCapture(capture);
  };

  const handleAnalyzeCapture = async (capture: VisionCapture) => {
    setAiLoading(true);
    setAiError(null);
    try {
      const res = await runAiAssessment({
        provider: aiProvider,
        captureId: capture.id,
        fallbackCapture: capture,
      });
      setAiResult(res);
    } catch (err) {
      setAiError(err instanceof Error ? err.message : 'Unable to run AI assessment.');
    } finally {
      setAiLoading(false);
    }
  };

  const verificationBadgeClass = (status: VerificationStatus) => {
    switch (status) {
      case 'Confirmed Threat':
        return 'bg-rose-100 text-rose-800 dark:bg-rose-500/20 dark:text-rose-300 border border-rose-300/70 dark:border-rose-400/30';
      case 'False Positive':
        return 'bg-slate-100 text-slate-700 dark:bg-slate-700/40 dark:text-slate-300 border border-slate-300/70 dark:border-slate-500/30';
      case 'Resolved':
        return 'bg-teal-100 text-teal-800 dark:bg-teal-500/20 dark:text-teal-300 border border-teal-300/70 dark:border-teal-400/30';
      case 'Unverified':
      default:
        return 'bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300 border border-amber-300/70 dark:border-amber-400/30';
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col xl:flex-row xl:items-end xl:justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-slate-100">
            {isEngineer ? 'AI Vision & Threat Monitor' : 'Camera & Sightings'}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {isEngineer
              ? 'Inspect Raspberry Pi 5 edge inference frames, toggle bounding boxes, and record LGU thesis verification labels.'
              : 'Review shoreline camera snapshots, check recommended field actions, and confirm ranger findings.'}
          </p>
        </div>

        {/* Segmented Filter Tabs */}
        <div
          className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 rounded-xl bg-white/80 dark:bg-[#0E262E] p-1 border border-emerald-900/10 dark:border-teal-400/20 shrink-0 shadow-xs"
          role="tablist"
          aria-label="Sighting Categories"
        >
          {FILTER_TABS.map((tab) => {
            const active = activeFilter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveFilter(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 min-h-[36px] ${
                  active
                    ? 'bg-emerald-600 text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {isEngineer ? tab.engineerLabel : tab.fieldLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Detection Gallery Grid */}
      {filteredCaptures.length === 0 ? (
        <div className="rounded-2xl estuarine-glass p-12 text-center">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            No camera sightings in this category
          </p>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Switch to All Photos or run a test check from Device &amp; Setup.
          </p>
          <button
            type="button"
            onClick={() => setActiveFilter('ALL')}
            className="mt-4 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
          >
            Show All Photos
          </button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredCaptures.map((capture) => {
            const isCritical =
              capture.human_detected ||
              capture.physical_damage_detected ||
              capture.mangrove_status === 'HUMAN_PRESENCE' ||
              capture.mangrove_status === 'PHYSICAL_DAMAGE';
            const isHealthy = capture.mangrove_status === 'HEALTHY';

            const topBadgeStyles = isCritical
              ? 'bg-rose-600 text-white'
              : isHealthy
                ? 'bg-emerald-600 text-white'
                : 'bg-amber-500 text-slate-950';

            return (
              <article
                key={capture.id}
                className="rounded-2xl estuarine-glass overflow-hidden flex flex-col justify-between transition-transform hover:-translate-y-0.5"
              >
                <div className="p-3.5 pb-0">
                  {/* Top Photo + Color-Coded Sighting Badge */}
                  <div className="relative">
                    <VisionBoundingBoxOverlay
                      imageUrl={capture.image_url}
                      alt={`${formatHealthStatusLabel(capture.mangrove_status)} sighting`}
                      status={capture.mangrove_status}
                      detections={capture.detections}
                      showBoxes={true}
                    />
                    <div
                      className={`absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold shadow-md ${topBadgeStyles}`}
                    >
                      {isCritical ? (
                        <ShieldAlert className="h-3.5 w-3.5 shrink-0" />
                      ) : isHealthy ? (
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      )}
                      <span>{formatHealthStatusLabel(capture.mangrove_status)}</span>
                    </div>
                  </div>
                </div>

                <div className="p-4 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        {isEngineer
                          ? `${Math.round(capture.confidence * 100)}% AI conf.`
                          : getCertaintyLabel(capture.confidence)}
                      </span>
                      <span className="text-xs text-slate-500 dark:text-slate-400">
                        {isEngineer
                          ? `${capture.detections.length} bbox`
                          : `${capture.detections.length} ${capture.detections.length === 1 ? 'Area' : 'Areas'} Highlighted`}
                      </span>
                    </div>

                    <p className="mt-2 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        Recommended Action:{' '}
                      </span>
                      {getRecommendedAction(capture.mangrove_status)}
                    </p>

                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-teal-400/10 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                      <span>{formatFullTimestamp(capture.timestamp)}</span>
                      {isEngineer && (
                        <span className="font-mono">
                          pH {capture.sensor_snapshot.ph.toFixed(2)} · {capture.sensor_snapshot.salinity_ppt.toFixed(1)} ppt
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-teal-400/10">
                    <span
                      className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${verificationBadgeClass(
                        capture.verification_status
                      )}`}
                    >
                      {isEngineer
                        ? `LGU: ${capture.verification_status}`
                        : getPlainVerificationLabel(capture.verification_status)}
                    </span>
                    <button
                      type="button"
                      onClick={() => openModal(capture)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap min-h-[38px]"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      {isEngineer ? 'Inspect Frame' : 'Review Photo'}
                    </button>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Detailed Inspection Modal */}
      {selectedCapture && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-6 no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="inspection-modal-title"
        >
          <div className="w-full max-w-5xl max-h-[92vh] overflow-y-auto rounded-2xl bg-[#EFF6F4] dark:bg-[#081A20] border border-emerald-900/15 dark:border-teal-400/25 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-emerald-900/10 dark:border-teal-400/15 bg-[#EFF6F4]/95 dark:bg-[#081A20]/95 backdrop-blur-md px-5 py-4">
              <div>
                <h3
                  id="inspection-modal-title"
                  className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100"
                >
                  Sighting Review · {formatHealthStatusLabel(selectedCapture.mangrove_status)}
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  {isEngineer
                    ? `${selectedCapture.id} · ${selectedCapture.station_id} · ${formatFullTimestamp(selectedCapture.timestamp)}`
                    : `Captured ${formatFullTimestamp(selectedCapture.timestamp)} · ${getCertaintyLabel(selectedCapture.confidence)}`}
                </p>
              </div>
              <button
                type="button"
                onClick={() => onSelectCapture(null)}
                aria-label="Close inspection modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 p-5">
              {/* Left: High-res frame + highlight toggle */}
              <div className="lg:col-span-7 space-y-3">
                <VisionBoundingBoxOverlay
                  imageUrl={selectedCapture.image_url}
                  alt={`Detailed inspection of ${formatHealthStatusLabel(selectedCapture.mangrove_status)}`}
                  status={selectedCapture.mangrove_status}
                  detections={selectedCapture.detections}
                  showBoxes={modalShowBoxes}
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setModalShowBoxes((prev) => !prev)}
                    className="inline-flex items-center gap-2 rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#0E262E] px-3.5 py-2 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:bg-slate-50 dark:hover:bg-teal-950/60 transition-colors"
                  >
                    {modalShowBoxes ? (
                      <>
                        <EyeOff className="h-4 w-4" />
                        Hide Area Highlights
                      </>
                    ) : (
                      <>
                        <Eye className="h-4 w-4" />
                        Show Area Highlights
                      </>
                    )}
                  </button>
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    {getRecommendedAction(selectedCapture.mangrove_status)}
                  </span>
                </div>

                {/* GPT Astra / Claude Opus 5.5 Sighting Correlation */}
                <div className="rounded-xl estuarine-glass p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                        AI Ecological Assessment
                      </h4>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div
                        role="group"
                        aria-label="Select AI model for sighting analysis"
                        className="inline-flex items-center rounded-lg border border-slate-300 dark:border-teal-400/20 bg-white dark:bg-[#07171C] p-0.5"
                      >
                        <button
                          type="button"
                          onClick={() => setAiProvider('gpt-astra')}
                          className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                            aiProvider === 'gpt-astra'
                              ? 'bg-emerald-600 text-white'
                              : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          GPT Astra
                        </button>
                        <button
                          type="button"
                          onClick={() => setAiProvider('claude-opus-5.5')}
                          className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                            aiProvider === 'claude-opus-5.5'
                              ? 'bg-emerald-600 text-white'
                              : 'text-slate-600 dark:text-slate-300'
                          }`}
                        >
                          Claude Opus 5.5
                        </button>
                      </div>
                      <button
                        type="button"
                        disabled={aiLoading}
                        onClick={() => void handleAnalyzeCapture(selectedCapture)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-60 transition-colors whitespace-nowrap"
                      >
                        <Sparkles className="h-3.5 w-3.5 shrink-0" />
                        {aiLoading ? 'Analyzing...' : 'Analyze Sighting'}
                      </button>
                    </div>
                  </div>

                  {aiError && (
                    <p className="text-xs text-rose-600 dark:text-rose-400">{aiError}</p>
                  )}

                  {aiResult && (
                    <div className="space-y-2 pt-2 border-t border-slate-200/80 dark:border-teal-400/15 text-xs">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                          {aiResult.provider === 'gpt-astra' ? 'GPT Astra' : 'Claude Opus 5.5'} (
                          {aiResult.model})
                        </span>
                        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                          {aiResult.mode === 'live_ai' ? `Live · ${aiResult.latency_ms} ms` : 'Built-in Synthesis'}
                        </span>
                      </div>
                      <p className="text-slate-800 dark:text-slate-100 leading-relaxed font-medium">
                        {aiResult.summary}
                      </p>
                      <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                        {aiResult.hydrology_correlation}
                      </p>
                      {aiResult.status_note && (
                        <p className="text-[11px] text-slate-500 dark:text-slate-400">
                          {aiResult.status_note}
                        </p>
                      )}
                    </div>
                  )}
                </div>
              </div>

              {/* Right: Highlights, Water Conditions at Photo Time & Verification */}
              <div className="lg:col-span-5 space-y-5">
                <div className="rounded-xl estuarine-glass p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {isEngineer ? 'AI Detection Boxes & Confidence' : 'Highlighted Areas in Photo'}
                  </h4>
                  <ul className="mt-3 space-y-2">
                    {selectedCapture.detections.map((det, idx) => (
                      <li
                        key={`${det.label}-${idx}`}
                        className="flex items-center justify-between text-xs py-1.5 border-b last:border-b-0 border-slate-100 dark:border-teal-400/10"
                      >
                        <span className="font-medium text-slate-800 dark:text-slate-100 capitalize">
                          {det.label.replace(/_/g, ' ')}
                        </span>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400 font-semibold">
                          {Math.round(det.confidence * 100)}%
                          {isEngineer ? ` · [${det.bbox.join(', ')}]` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>

                <div className="rounded-xl estuarine-glass p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {isEngineer ? 'Synchronized ESP32 Hydrology Snapshot' : 'Water Conditions at Photo Time'}
                  </h4>
                  <div className="mt-3 grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="block text-slate-500 dark:text-slate-400">Water Acidity</span>
                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                        {selectedCapture.sensor_snapshot.ph.toFixed(2)} pH
                      </span>
                    </div>
                    <div>
                      <span className="block text-slate-500 dark:text-slate-400">Saltiness</span>
                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                        {selectedCapture.sensor_snapshot.salinity_ppt.toFixed(1)} ppt
                        {isEngineer ? ` (${selectedCapture.sensor_snapshot.ec_ms_cm.toFixed(1)} mS/cm)` : ''}
                      </span>
                    </div>
                    <div>
                      <span className="block text-slate-500 dark:text-slate-400">Temperature</span>
                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                        {selectedCapture.sensor_snapshot.water_temp_c.toFixed(1)} °C
                      </span>
                    </div>
                    <div>
                      <span className="block text-slate-500 dark:text-slate-400">Tide Depth</span>
                      <span className="font-mono text-sm font-bold text-slate-900 dark:text-slate-100">
                        {selectedCapture.sensor_snapshot.water_level_cm.toFixed(1)} cm
                      </span>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl estuarine-glass p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {isEngineer ? 'LGU Verification & Thesis Evaluation' : 'Ranger & LGU Verification'}
                  </h4>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                    Confirm what you see on site so LGU records stay accurate.
                  </p>
                  <div className="mt-3 grid grid-cols-2 gap-2">
                    {VERIFICATION_OPTIONS.map((opt) => {
                      const active = selectedCapture.verification_status === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          onClick={() =>
                            onUpdateVerification(selectedCapture.id, opt.value, notesDraft)
                          }
                          className={`rounded-xl px-3 py-2 text-xs font-semibold border transition-colors text-left ${
                            active
                              ? opt.value === 'Confirmed Threat'
                                ? 'bg-rose-600 text-white border-rose-600'
                                : opt.value === 'False Positive'
                                  ? 'bg-amber-600 text-white border-amber-600'
                                  : 'bg-emerald-600 text-white border-emerald-600'
                              : 'border-slate-300 dark:border-teal-400/20 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/50'
                          }`}
                        >
                          {isEngineer ? opt.value : opt.fieldLabel}
                        </button>
                      );
                    })}
                  </div>

                  <label
                    htmlFor="verification-notes"
                    className="block mt-3 text-xs font-medium text-slate-700 dark:text-slate-300"
                  >
                    Field Patrol Remarks
                  </label>
                  <div className="mt-1.5 flex gap-2">
                    <input
                      id="verification-notes"
                      type="text"
                      value={notesDraft}
                      onChange={(e) => setNotesDraft(e.target.value)}
                      placeholder="Add patrol or ground-truth notes..."
                      className="flex-1 rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3 py-2 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        onUpdateVerification(
                          selectedCapture.id,
                          selectedCapture.verification_status,
                          notesDraft
                        )
                      }
                      className="rounded-xl bg-slate-900 dark:bg-teal-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800 dark:hover:bg-teal-500 whitespace-nowrap"
                    >
                      Save Note
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
