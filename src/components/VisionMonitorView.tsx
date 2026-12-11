import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  ImagePlus,
  Leaf,
  ShieldAlert,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import type { DashboardViewMode } from '../services/dataService';
import { runAiAssessment, uploadPlantPhoto } from '../services/aiClient';
import { VISION_IMAGE_PATHS } from '../services/seedData';
import type {
  AiAnalysisResult,
  AiProviderTarget,
  AuditLogEntry,
  UserRole,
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
  userRole: UserRole;
  onSelectCapture: (capture: VisionCapture | null) => void;
  onUpdateVerification: (
    captureId: string,
    status: VerificationStatus,
    notes?: string
  ) => void;
  onUploadCapture?: (capture: VisionCapture, updatedLogs?: AuditLogEntry[]) => void;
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

function resizeImageFileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      if (!result) {
        reject(new Error('Selected file was empty.'));
        return;
      }
      const img = new Image();
      img.onerror = () => reject(new Error('Unsupported or corrupted image file.'));
      img.onload = () => {
        const maxWidth = 880;
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(result);
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.82));
      };
      img.src = result;
    };
    reader.readAsDataURL(file);
  });
}

export const VisionMonitorView: React.FC<VisionMonitorViewProps> = ({
  captures,
  selectedCapture,
  viewMode,
  userRole,
  onSelectCapture,
  onUpdateVerification,
  onUploadCapture,
}) => {
  const [activeFilter, setActiveFilter] = useState<VisionCategoryFilter>('ALL');
  const [modalShowBoxes, setModalShowBoxes] = useState(true);
  const [notesDraft, setNotesDraft] = useState('');
  const [aiProvider, setAiProvider] = useState<AiProviderTarget>('gpt-astra');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiAnalysisResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // Ranger & Admin Plant Photo Upload Modal State
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadCondition, setUploadCondition] = useState<'HEALTHY' | 'UNHEALTHY'>('HEALTHY');
  const [uploadUnhealthyType, setUploadUnhealthyType] = useState<
    'LEAF_DISCOLORATION' | 'LEAF_LOSS' | 'PHYSICAL_DAMAGE' | 'CANOPY_CHANGE'
  >('LEAF_DISCOLORATION');
  const [uploadImageUrl, setUploadImageUrl] = useState<string>(VISION_IMAGE_PATHS.HEALTHY);
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadAiProvider, setUploadAiProvider] = useState<AiProviderTarget>('auto');
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const isViewer = userRole === 'VIEWER';
  const isEngineer = !isViewer && viewMode === 'engineer';
  const canReview = userRole === 'ADMIN' || userRole === 'PERSONNEL';

  const filteredCaptures = useMemo(() => {
    if (isViewer) {
      // Viewers only see healthy Rhizophora photos uploaded by Rangers or Admins
      return captures.filter(
        (c) =>
          (c.uploaded_by_role === 'ADMIN' || c.uploaded_by_role === 'PERSONNEL') &&
          c.plant_condition !== 'UNHEALTHY'
      );
    }
    return filterVisionCaptures(captures, activeFilter);
  }, [captures, activeFilter, isViewer]);

  const openModal = (capture: VisionCapture) => {
    setNotesDraft(capture.verification_notes ?? '');
    setModalShowBoxes(true);
    setAiResult(capture.ai_care_tips ?? null);
    setAiError(null);
    onSelectCapture(capture);
  };

  const handleOpenUploadModal = () => {
    setUploadError(null);
    setUploadCondition('HEALTHY');
    setUploadUnhealthyType('LEAF_DISCOLORATION');
    setUploadImageUrl(VISION_IMAGE_PATHS.HEALTHY);
    setUploadNotes('');
    setShowUploadModal(true);
  };

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.type.toLowerCase())) {
      setUploadError('Please choose a JPEG, PNG, or WebP photo.');
      return;
    }
    try {
      const dataUrl = await resizeImageFileToDataUrl(file);
      setUploadImageUrl(dataUrl);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to process image.');
    }
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canReview) return;
    setUploadError(null);
    setUploading(true);
    try {
      const res = await uploadPlantPhoto({
        imageDataUrl: uploadImageUrl,
        plantCondition: uploadCondition,
        mangroveStatus: uploadCondition === 'HEALTHY' ? 'HEALTHY' : uploadUnhealthyType,
        notes: uploadNotes.trim() || undefined,
        provider: uploadAiProvider,
      });
      if (!res.ok || !res.capture) {
        setUploadError(res.error ?? 'Failed to upload photo.');
        return;
      }
      onUploadCapture?.(res.capture, res.auditLogs);
      setShowUploadModal(false);
      // For Unhealthy plant uploads, automatically open inspection view showing AI Care Tips
      if (uploadCondition === 'UNHEALTHY') {
        setNotesDraft(res.capture.verification_notes ?? '');
        setModalShowBoxes(false);
        setAiResult(res.aiAnalysis ?? res.capture.ai_care_tips ?? null);
        setAiError(null);
        onSelectCapture(res.capture);
      }
    } catch {
      setUploadError('Could not connect to upload endpoint.');
    } finally {
      setUploading(false);
    }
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
            {isViewer
              ? 'Uploaded Rhizophora Gallery'
              : isEngineer
                ? 'AI Vision & Threat Monitor'
                : 'Camera & Sightings'}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {isViewer
              ? 'Browse healthy Rhizophora apiculata mangrove photos uploaded by Rangers and Admins at Tawsan Mangrove Forest Ecopark.'
              : isEngineer
                ? 'Inspect Raspberry Pi 5 edge frames, upload plant photos for AI rehabilitation analysis, and record LGU labels.'
                : 'Upload healthy plants for visitors to enjoy, upload unhealthy plants for AI care tips, and review camera sightings.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          {canReview && (
            <button
              type="button"
              onClick={handleOpenUploadModal}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-4 py-2.5 text-xs font-bold text-white shadow-sm transition-colors whitespace-nowrap min-h-[40px]"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span>Upload Rhizophora Photo</span>
            </button>
          )}

          {/* Segmented Filter Tabs (Hidden for Viewer so they only see uploaded Rhizophora gallery) */}
          {!isViewer && (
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
          )}
        </div>
      </div>

      {/* Detection Gallery Grid */}
      {filteredCaptures.length === 0 ? (
        <div className="rounded-2xl estuarine-glass p-12 text-center space-y-2">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {isViewer
              ? 'No Rhizophora apiculata photos uploaded yet'
              : 'No camera sightings in this category'}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            {isViewer
              ? 'Healthy mangrove photos uploaded by Rangers and Site Admins will appear here automatically.'
              : 'Switch to All Photos or upload a new Rhizophora photo above.'}
          </p>
          {!isViewer && (
            <button
              type="button"
              onClick={() => setActiveFilter('ALL')}
              className="mt-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
            >
              Show All Photos
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-5">
          {filteredCaptures.map((capture) => {
            const isCritical =
              capture.physical_damage_detected ||
              capture.mangrove_status === 'PHYSICAL_DAMAGE' ||
              (capture.human_detected && capture.verification_status === 'Confirmed Threat');
            const isObservation =
              (capture.human_detected || capture.mangrove_status === 'HUMAN_PRESENCE') &&
              !isCritical;
            const isHealthy = capture.mangrove_status === 'HEALTHY';

            const topBadgeStyles = isCritical
              ? 'bg-rose-600 text-white'
              : isObservation
                ? 'bg-cyan-600 text-white'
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
                      showBoxes={!isViewer && !capture.uploaded_by_role}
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
                      <span>
                        {isViewer
                          ? 'Healthy Rhizophora'
                          : formatHealthStatusLabel(capture.mangrove_status)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="p-4 flex-1 flex flex-col justify-between">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        {capture.uploaded_by_role
                          ? `Uploaded by ${capture.uploaded_by_role === 'ADMIN' ? 'Admin' : 'Ranger'}${capture.uploaded_by_name ? ` · ${capture.uploaded_by_name}` : ''}`
                          : isEngineer
                            ? `${Math.round(capture.confidence * 100)}% AI conf.`
                            : getCertaintyLabel(capture.confidence)}
                      </span>
                      {!isViewer && !capture.uploaded_by_role && (
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          {isEngineer
                            ? `${capture.detections.length} bbox`
                            : `${capture.detections.length} ${capture.detections.length === 1 ? 'Area' : 'Areas'} Highlighted`}
                        </span>
                      )}
                      {!isViewer && capture.plant_condition === 'UNHEALTHY' && capture.ai_care_tips && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <Sparkles className="h-3 w-3" />
                          AI Care Tips Ready
                        </span>
                      )}
                    </div>

                    <p className="mt-2 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        {isViewer ? 'Field Note: ' : capture.ai_care_tips ? 'AI Rescue Summary: ' : 'Recommended Action: '}
                      </span>
                      {capture.upload_notes && isViewer
                        ? capture.upload_notes
                        : isViewer
                          ? 'Healthy Rhizophora apiculata mangrove thriving at Tawsan Mangrove Forest Ecopark.'
                          : capture.ai_care_tips
                            ? capture.ai_care_tips.summary
                            : capture.upload_notes || getRecommendedAction(capture.mangrove_status)}
                    </p>

                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-teal-400/10 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                      <span>{formatFullTimestamp(capture.timestamp)}</span>
                      {isEngineer && (
                        <span className="font-mono">
                          {capture.model_version ?? 'rhizoguard-vis-v1.0-mock'} · pH {capture.sensor_snapshot.ph.toFixed(2)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 flex items-center justify-between gap-2 pt-3 border-t border-slate-100 dark:border-teal-400/10">
                    {isViewer ? (
                      <span className="inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold bg-emerald-100 text-emerald-800 dark:bg-emerald-500/20 dark:text-emerald-300 border border-emerald-300/70 dark:border-emerald-400/30">
                        Verified by Patrol Team
                      </span>
                    ) : (
                      <span
                        className={`inline-flex items-center rounded-full px-2.5 py-1 text-[11px] font-semibold ${verificationBadgeClass(
                          capture.verification_status
                        )}`}
                      >
                        {isEngineer
                          ? `LGU: ${capture.verification_status}`
                          : getPlainVerificationLabel(capture.verification_status)}
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() => openModal(capture)}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors whitespace-nowrap min-h-[38px]"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      {isViewer
                        ? 'View Photo'
                        : capture.ai_care_tips
                          ? 'View AI Care Tips'
                          : isEngineer
                            ? 'Inspect Frame'
                            : 'Review Photo'}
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
                    ? `${selectedCapture.id} · ${selectedCapture.model_version ?? 'rhizoguard-vis-v1.0-mock'} · ${formatFullTimestamp(selectedCapture.timestamp)}`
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
                  showBoxes={!isViewer && modalShowBoxes}
                />

                <div className="flex flex-wrap items-center justify-between gap-3">
                  {!isViewer && (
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
                  )}
                  <span className="text-xs text-slate-600 dark:text-slate-300">
                    {getRecommendedAction(selectedCapture.mangrove_status)}
                  </span>
                </div>

                {/* GPT Astra / Claude Opus 5.5 Sighting Correlation (Ranger & Admin only) */}
                {canReview && (
                  <div className="rounded-xl estuarine-glass p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                          AI Visual Indicator Assessment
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
                      <div className="space-y-2.5 pt-2 border-t border-slate-200/80 dark:border-teal-400/15 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                            {aiResult.provider === 'gpt-astra' ? 'GPT Astra' : 'Claude Opus 5.5'} (
                            {aiResult.model})
                          </span>
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                            {aiResult.mode === 'live_ai' ? `Live · ${aiResult.latency_ms} ms` : 'AI Care Advisor'}
                          </span>
                        </div>
                        <p className="text-slate-800 dark:text-slate-100 leading-relaxed font-medium">
                          {aiResult.summary}
                        </p>
                        <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                          {aiResult.visual_indicator_summary}
                        </p>
                        <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                          {aiResult.hydrology_correlation}
                        </p>
                        {aiResult.recommended_actions && aiResult.recommended_actions.length > 0 && (
                          <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-3 space-y-1.5">
                            <p className="font-bold text-emerald-800 dark:text-emerald-200">
                              Care Tips to Save &amp; Restore This Rhizophora:
                            </p>
                            <ol className="list-decimal list-inside space-y-1 text-slate-700 dark:text-slate-200 leading-relaxed">
                              {aiResult.recommended_actions.map((tip, idx) => (
                                <li key={idx}>{tip}</li>
                              ))}
                            </ol>
                          </div>
                        )}
                        {aiResult.status_note && (
                          <p className="text-[11px] text-slate-500 dark:text-slate-400">
                            {aiResult.status_note}
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Right: Highlights, Water Conditions at Photo Time & Verification */}
              <div className="lg:col-span-5 space-y-5">
                {!isViewer && (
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
                )}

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

                {canReview ? (
                  <div className="rounded-xl estuarine-glass p-4">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      {isEngineer ? 'LGU Verification & Thesis Evaluation' : 'Ranger & LGU Verification'}
                    </h4>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      AI reports visual indicators only (not a diagnosis). Confirm what you see on site so LGU records stay accurate.
                    </p>
                    {selectedCapture.human_detected && (
                      <p className="mt-1.5 text-[11px] font-medium text-cyan-700 dark:text-cyan-300">
                        Human presence logged strictly as a low-severity observation — zero facial recognition or identity tracking.
                      </p>
                    )}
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
                ) : (
                  <div className="rounded-xl estuarine-glass p-4 space-y-1.5">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      Sanctuary Gallery Note
                    </h4>
                    <p className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
                      Status: <strong>{getPlainVerificationLabel(selectedCapture.verification_status)}</strong>. Visual indicators are informational only — verification and field patrol remarks are managed by Rangers and Admins.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Upload Rhizophora Photo Modal (Ranger & Admin only) */}
      {showUploadModal && canReview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-6 no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="upload-plant-modal-title"
        >
          <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-[#EFF6F4] dark:bg-[#081A20] border border-emerald-900/15 dark:border-teal-400/25 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-emerald-900/10 dark:border-teal-400/15 bg-[#EFF6F4]/95 dark:bg-[#081A20]/95 backdrop-blur-md px-5 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600/15 text-emerald-700 dark:text-emerald-300">
                  <ImagePlus className="h-5 w-5" />
                </div>
                <div>
                  <h3
                    id="upload-plant-modal-title"
                    className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100"
                  >
                    Upload Rhizophora apiculata Photo
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Share healthy mangroves with Viewers, or upload an unhealthy plant for AI care tips.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                aria-label="Close upload modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitUpload(e)} className="p-5 space-y-4">
              {/* Condition Choice */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setUploadCondition('HEALTHY');
                    if (uploadImageUrl === VISION_IMAGE_PATHS.LEAF_DISCOLORATION) {
                      setUploadImageUrl(VISION_IMAGE_PATHS.HEALTHY);
                    }
                  }}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    uploadCondition === 'HEALTHY'
                      ? 'border-emerald-500 bg-emerald-500/15 ring-1 ring-emerald-500'
                      : 'border-slate-300 dark:border-teal-400/20 bg-white/60 dark:bg-[#0B2027]/70'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <Leaf className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    Healthy Plant
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    Publishes directly to the Viewer Gallery alongside live water conditions.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setUploadCondition('UNHEALTHY');
                    if (uploadImageUrl === VISION_IMAGE_PATHS.HEALTHY) {
                      setUploadImageUrl(VISION_IMAGE_PATHS.LEAF_DISCOLORATION);
                    }
                  }}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    uploadCondition === 'UNHEALTHY'
                      ? 'border-amber-500 bg-amber-500/15 ring-1 ring-amber-500'
                      : 'border-slate-300 dark:border-teal-400/20 bg-white/60 dark:bg-[#0B2027]/70'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <Sparkles className="h-4 w-4 text-amber-500" />
                    Unhealthy Plant
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    AI analyzes visual indicators + live water data and generates care tips to save it.
                  </p>
                </button>
              </div>

              {uploadCondition === 'UNHEALTHY' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="upload-stress-type"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Visible Plant Stress
                    </label>
                    <select
                      id="upload-stress-type"
                      value={uploadUnhealthyType}
                      onChange={(e) =>
                        setUploadUnhealthyType(
                          e.target.value as
                            | 'LEAF_DISCOLORATION'
                            | 'LEAF_LOSS'
                            | 'PHYSICAL_DAMAGE'
                            | 'CANOPY_CHANGE'
                        )
                      }
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3 py-2.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="LEAF_DISCOLORATION">Yellowing / Leaf Discoloration</option>
                      <option value="LEAF_LOSS">Leaf Loss / Shedding</option>
                      <option value="PHYSICAL_DAMAGE">Broken Stem or Prop Roots</option>
                      <option value="CANOPY_CHANGE">Canopy Thinning / Stress</option>
                    </select>
                  </div>

                  <div>
                    <label
                      htmlFor="upload-ai-model"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      AI Care Advisor Engine
                    </label>
                    <select
                      id="upload-ai-model"
                      value={uploadAiProvider}
                      onChange={(e) => setUploadAiProvider(e.target.value as AiProviderTarget)}
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3 py-2.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="auto">Auto (Configured AI or Built-in Tips)</option>
                      <option value="gpt-astra">GPT Astra</option>
                      <option value="claude-opus-5.5">Claude Opus 5.5</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Image Picker & Preview */}
              <div className="rounded-xl border border-slate-200 dark:border-teal-400/20 bg-white/70 dark:bg-[#0B2027]/70 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="plant-photo-file"
                    className="text-xs font-semibold text-slate-800 dark:text-slate-200"
                  >
                    Upload Photo from Device (JPEG / PNG / WebP)
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">Quick sample:</span>
                    <button
                      type="button"
                      onClick={() => setUploadImageUrl(VISION_IMAGE_PATHS.HEALTHY)}
                      className="rounded-md border border-slate-300 dark:border-teal-400/25 px-2 py-0.5 text-slate-700 dark:text-slate-200 hover:bg-emerald-500/15"
                    >
                      Healthy Sample
                    </button>
                    <button
                      type="button"
                      onClick={() => setUploadImageUrl(VISION_IMAGE_PATHS.LEAF_DISCOLORATION)}
                      className="rounded-md border border-slate-300 dark:border-teal-400/25 px-2 py-0.5 text-slate-700 dark:text-slate-200 hover:bg-amber-500/15"
                    >
                      Yellow Leaves Sample
                    </button>
                  </div>
                </div>

                <input
                  id="plant-photo-file"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handleFileSelected(e)}
                  className="block w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-600 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-white hover:file:bg-emerald-500 cursor-pointer"
                />

                <div className="aspect-[16/9] w-full overflow-hidden rounded-xl border border-slate-200 dark:border-teal-400/20 bg-slate-900">
                  <img
                    src={uploadImageUrl}
                    alt="Selected Rhizophora apiculata preview"
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="upload-field-notes"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                >
                  {uploadCondition === 'HEALTHY'
                    ? 'Caption / Note for Sanctuary Viewers (Optional)'
                    : 'Field Observation Notes for AI Analysis (Optional)'}
                </label>
                <textarea
                  id="upload-field-notes"
                  rows={2}
                  maxLength={400}
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  placeholder={
                    uploadCondition === 'HEALTHY'
                      ? 'e.g. thriving Rhizophora sapling plot along Sector B boardwalk'
                      : 'e.g. yellowing lower leaves and tangled plastic debris around prop roots'
                  }
                  className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {uploadError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-300"
                >
                  {uploadError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUploadModal(false)}
                  className="rounded-xl border border-slate-300 dark:border-teal-400/25 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={uploading}
                  className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold text-white shadow-sm disabled:opacity-60 transition-colors ${
                    uploadCondition === 'HEALTHY'
                      ? 'bg-emerald-600 hover:bg-emerald-500'
                      : 'bg-amber-600 hover:bg-amber-500'
                  }`}
                >
                  <Upload className="h-4 w-4" />
                  {uploading
                    ? 'Uploading...'
                    : uploadCondition === 'HEALTHY'
                      ? 'Upload & Share to Viewers'
                      : 'Upload & Get AI Care Tips'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
