import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Camera,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  ImagePlus,
  Leaf,
  Loader2,
  Pencil,
  ShieldAlert,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { DashboardViewMode } from '../services/dataService';
import {
  analyzePlantPhotoPreview,
  deletePlantCapture,
  type PhotoPredictionPreview,
  runAiAssessment,
  updatePlantCapture,
  uploadPlantPhoto,
} from '../services/aiClient';
import { VISION_IMAGE_PATHS } from '../services/seedData';
import type {
  AiAnalysisResult,
  AiProviderTarget,
  AuditLogEntry,
  IncidentAlert,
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
  onUploadCapture?: (
    capture: VisionCapture,
    updatedLogs?: AuditLogEntry[],
    newAlert?: IncidentAlert
  ) => void;
  onUpdateCapture?: (capture: VisionCapture, updatedLogs?: AuditLogEntry[]) => void;
  onDeleteCapture?: (captureId: string, updatedLogs?: AuditLogEntry[]) => void;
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
  onUpdateCapture,
  onDeleteCapture,
}) => {
  const [activeFilter, setActiveFilter] = useState<VisionCategoryFilter>('ALL');
  const [modalShowBoxes, setModalShowBoxes] = useState(true);
  const [showRawOutput, setShowRawOutput] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [aiProvider, setAiProvider] = useState<AiProviderTarget>('gemini-4-hydrogen');
  const [aiLoading, setAiLoading] = useState(false);
  const [aiResult, setAiResult] = useState<AiAnalysisResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // Ranger & Admin Plant Photo Upload Modal State (AI auto-predicts Healthy vs Unhealthy)
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadImageUrl, setUploadImageUrl] = useState<string>(VISION_IMAGE_PATHS.HEALTHY);
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadAiProvider, setUploadAiProvider] = useState<AiProviderTarget>('auto');
  const [uploadPrediction, setUploadPrediction] = useState<PhotoPredictionPreview | null>(null);
  const [predictingUpload, setPredictingUpload] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const predictionSeqRef = useRef(0);

  // Ranger & Admin Edit Photo Modal State
  const [editingCapture, setEditingCapture] = useState<VisionCapture | null>(null);
  const [editCondition, setEditCondition] = useState<'HEALTHY' | 'UNHEALTHY'>('HEALTHY');
  const [editUnhealthyType, setEditUnhealthyType] = useState<
    'LEAF_DISCOLORATION' | 'LEAF_LOSS' | 'PHYSICAL_DAMAGE' | 'CANOPY_CHANGE'
  >('LEAF_DISCOLORATION');
  const [editImageUrl, setEditImageUrl] = useState<string>('');
  const [editNotes, setEditNotes] = useState('');
  const [editAiProvider, setEditAiProvider] = useState<AiProviderTarget>('auto');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Inline Remove Photo Confirmation State
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const isEngineer = viewMode === 'engineer';
  const canReview = userRole === 'ADMIN' || userRole === 'PERSONNEL';

  const formatProviderLabel = (provider: string | undefined): string => {
    if (provider === 'gemini-4-hydrogen') return 'Gemini 4 Hydrogen';
    if (provider === 'claude-opus-5.5') return 'Claude Opus 5.5';
    return 'GPT Astra';
  };

  const filteredCaptures = useMemo(
    () => filterVisionCaptures(captures, activeFilter),
    [captures, activeFilter]
  );

  const runLiveUploadPrediction = async (
    imageUrl: string,
    provider: AiProviderTarget,
    notes: string
  ) => {
    const seq = ++predictionSeqRef.current;
    setPredictingUpload(true);
    setUploadError(null);
    try {
      const preview = await analyzePlantPhotoPreview({
        imageDataUrl: imageUrl,
        provider,
        notes: notes.trim() || undefined,
      });
      if (seq !== predictionSeqRef.current) return;
      if (!preview.ok) {
        setUploadPrediction(null);
        setUploadError(preview.error ?? 'AI could not analyze this photo.');
      } else {
        setUploadPrediction(preview);
      }
    } catch {
      if (seq !== predictionSeqRef.current) return;
      setUploadPrediction(null);
      setUploadError('Unable to reach AI photo predictor.');
    } finally {
      if (seq === predictionSeqRef.current) {
        setPredictingUpload(false);
      }
    }
  };

  useEffect(() => {
    if (!showUploadModal) return;
    void runLiveUploadPrediction(uploadImageUrl, uploadAiProvider, uploadNotes);
  }, [showUploadModal, uploadImageUrl, uploadAiProvider]);

  const openModal = (capture: VisionCapture) => {
    setNotesDraft(capture.verification_notes ?? '');
    setModalShowBoxes(true);
    setShowRawOutput(false);
    setAiResult(capture.ai_care_tips ?? null);
    setAiError(null);
    onSelectCapture(capture);
  };

  const handleOpenUploadModal = () => {
    setUploadError(null);
    setUploadPrediction(null);
    setUploadImageUrl(VISION_IMAGE_PATHS.HEALTHY);
    setUploadNotes('');
    setUploadAiProvider('auto');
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
        notes: uploadNotes.trim() || undefined,
        provider: uploadAiProvider,
      });
      if (!res.ok || !res.capture) {
        setUploadError(res.error ?? 'Failed to analyze and upload photo.');
        return;
      }
      onUploadCapture?.(res.capture, res.auditLogs, res.newAlert);
      setShowUploadModal(false);
      // For AI-predicted Unhealthy plant uploads, open inspection view showing structured assessment + care tips
      if (res.capture.plant_condition === 'UNHEALTHY') {
        setNotesDraft(res.capture.verification_notes ?? '');
        setModalShowBoxes(true);
        setShowRawOutput(false);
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

  const handleOpenEditModal = (capture: VisionCapture) => {
    setEditError(null);
    const derivedCondition: 'HEALTHY' | 'UNHEALTHY' =
      capture.plant_condition === 'UNHEALTHY' ||
      (capture.mangrove_status !== 'HEALTHY' && capture.mangrove_status !== 'HUMAN_PRESENCE')
        ? 'UNHEALTHY'
        : 'HEALTHY';
    const derivedType =
      capture.mangrove_status === 'LEAF_LOSS' ||
      capture.mangrove_status === 'PHYSICAL_DAMAGE' ||
      capture.mangrove_status === 'CANOPY_CHANGE'
        ? capture.mangrove_status
        : 'LEAF_DISCOLORATION';
    setEditCondition(derivedCondition);
    setEditUnhealthyType(derivedType);
    setEditImageUrl(capture.image_url);
    setEditNotes(capture.upload_notes ?? capture.verification_notes ?? '');
    setEditAiProvider('auto');
    setEditingCapture(capture);
  };

  const handleEditFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setEditError(null);
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.type.toLowerCase())) {
      setEditError('Please choose a JPEG, PNG, or WebP photo.');
      return;
    }
    try {
      const dataUrl = await resizeImageFileToDataUrl(file);
      setEditImageUrl(dataUrl);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Unable to process image.');
    }
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canReview || !editingCapture) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      const res = await updatePlantCapture(
        editingCapture.id,
        {
          plantCondition: editCondition,
          mangroveStatus: editCondition === 'HEALTHY' ? 'HEALTHY' : editUnhealthyType,
          notes: editNotes.trim(),
          imageDataUrl: editImageUrl !== editingCapture.image_url ? editImageUrl : undefined,
          provider: editAiProvider,
        },
        editingCapture
      );
      if (!res.ok || !res.capture) {
        setEditError(res.error ?? 'Failed to save photo changes.');
        return;
      }
      onUpdateCapture?.(res.capture, res.auditLogs);
      if (selectedCapture?.id === res.capture.id) {
        setNotesDraft(res.capture.verification_notes ?? '');
        setAiResult(res.aiAnalysis ?? res.capture.ai_care_tips ?? null);
      }
      setEditingCapture(null);
    } catch {
      setEditError('Could not save photo changes.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async (captureId: string) => {
    if (!canReview) return;
    setDeletingId(captureId);
    try {
      const res = await deletePlantCapture(captureId);
      if (res.ok) {
        onDeleteCapture?.(captureId, res.auditLogs);
        setConfirmDeleteId(null);
        if (selectedCapture?.id === captureId) {
          onSelectCapture(null);
        }
      }
    } finally {
      setDeletingId(null);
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
            {isEngineer ? 'AI Vision & Protection Monitor' : 'Camera & Sightings'}
          </h2>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {isEngineer
              ? 'Manage Rhizophora photos, inspect Raspberry Pi 5 edge frames, and generate AI conservation tips.'
              : 'Add, edit, or remove mangrove photos, generate AI care tips for threatened plants, and verify patrol sightings.'}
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
              <span>Add Mangrove Photo</span>
            </button>
          )}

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
      </div>

      {/* Detection Gallery Grid */}
      {filteredCaptures.length === 0 ? (
        <div className="rounded-2xl estuarine-glass p-12 text-center space-y-2">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            No camera sightings in this category
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            Switch to All Photos or add a new Rhizophora conservation photo above.
          </p>
          <button
            type="button"
            onClick={() => setActiveFilter('ALL')}
            className="mt-2 rounded-xl bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 transition-colors"
          >
            Show All Photos
          </button>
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
                      showBoxes={!capture.uploaded_by_role}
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
                        {capture.uploaded_by_role
                          ? `Uploaded by ${capture.uploaded_by_role === 'ADMIN' ? 'Admin' : 'Ranger'}${capture.uploaded_by_name ? ` · ${capture.uploaded_by_name}` : ''}`
                          : isEngineer
                            ? `${Math.round(capture.confidence * 100)}% AI conf.`
                            : getCertaintyLabel(capture.confidence)}
                      </span>
                      {!capture.uploaded_by_role && (
                        <span className="text-xs text-slate-500 dark:text-slate-400">
                          {isEngineer
                            ? `${capture.detections.length} bbox`
                            : `${capture.detections.length} ${capture.detections.length === 1 ? 'Area' : 'Areas'} Highlighted`}
                        </span>
                      )}
                      {capture.plant_condition === 'UNHEALTHY' && capture.ai_care_tips && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                          <Sparkles className="h-3 w-3" />
                          AI Care Tips Ready
                        </span>
                      )}
                    </div>

                    <p className="mt-2 text-xs text-slate-700 dark:text-slate-300 leading-relaxed">
                      <span className="font-semibold text-emerald-700 dark:text-emerald-300">
                        {capture.ai_care_tips ? 'AI Rescue Summary: ' : 'Field Note: '}
                      </span>
                      {capture.ai_care_tips
                        ? capture.ai_care_tips.summary
                        : capture.upload_notes || getRecommendedAction(capture.mangrove_status)}
                    </p>

                    {(capture.discoloration_score !== undefined ||
                      capture.leaf_count !== undefined ||
                      capture.canopy_coverage_pct !== undefined) && (
                      <div className="mt-2.5 grid grid-cols-3 gap-1.5 text-[11px] font-mono">
                        <div className="rounded-lg bg-emerald-950/[0.04] dark:bg-[#07171C]/70 px-2 py-1 border border-emerald-900/10 dark:border-teal-400/10">
                          <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                            Discolor
                          </span>
                          <span className="font-bold text-slate-800 dark:text-slate-100">
                            {((capture.discoloration_score ?? 0) * 100).toFixed(0)}%
                          </span>
                        </div>
                        <div className="rounded-lg bg-emerald-950/[0.04] dark:bg-[#07171C]/70 px-2 py-1 border border-emerald-900/10 dark:border-teal-400/10">
                          <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                            Leaves
                          </span>
                          <span className="font-bold text-slate-800 dark:text-slate-100">
                            {capture.leaf_count ?? '—'}
                          </span>
                        </div>
                        <div className="rounded-lg bg-emerald-950/[0.04] dark:bg-[#07171C]/70 px-2 py-1 border border-emerald-900/10 dark:border-teal-400/10">
                          <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                            Canopy
                          </span>
                          <span className="font-bold text-slate-800 dark:text-slate-100">
                            {capture.canopy_coverage_pct !== undefined
                              ? `${capture.canopy_coverage_pct}%`
                              : '—'}
                          </span>
                        </div>
                      </div>
                    )}

                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-teal-400/10 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                      <span>{formatFullTimestamp(capture.timestamp)}</span>
                      {isEngineer && (
                        <span className="font-mono">
                          {capture.model_version ?? 'rhizoguard-vis-v1.0-mock'} · pH {capture.sensor_snapshot.ph.toFixed(2)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 space-y-2.5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
                    <div className="flex items-center justify-between gap-2">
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
                        {capture.ai_care_tips
                          ? 'View AI Care Tips'
                          : isEngineer
                            ? 'Inspect Frame'
                            : 'Review Photo'}
                      </button>
                    </div>

                    {canReview && (
                      <div className="flex items-center justify-end gap-2 pt-1">
                        {confirmDeleteId === capture.id ? (
                          <div className="flex items-center gap-1.5 w-full justify-between rounded-xl border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5">
                            <span className="text-[11px] font-semibold text-rose-700 dark:text-rose-300">
                              Remove photo?
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteId(null)}
                                className="rounded-lg border border-slate-300 dark:border-teal-400/25 px-2.5 py-1 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-white/60 dark:hover:bg-white/10"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                disabled={deletingId === capture.id}
                                onClick={() => void handleConfirmDelete(capture.id)}
                                className="rounded-lg bg-rose-600 hover:bg-rose-500 px-2.5 py-1 text-[11px] font-bold text-white disabled:opacity-60"
                              >
                                {deletingId === capture.id ? 'Removing...' : 'Confirm Remove'}
                              </button>
                            </div>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => handleOpenEditModal(capture)}
                              aria-label={`Edit photo ${capture.id}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 dark:border-teal-400/25 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/50 transition-colors"
                            >
                              <Pencil className="h-3 w-3" />
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => setConfirmDeleteId(capture.id)}
                              aria-label={`Remove photo ${capture.id}`}
                              className="inline-flex items-center gap-1 rounded-lg border border-rose-300 dark:border-rose-500/30 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40 transition-colors"
                            >
                              <Trash2 className="h-3 w-3" />
                              Remove
                            </button>
                          </>
                        )}
                      </div>
                    )}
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
              <div className="flex items-center gap-2">
                {canReview && (
                  <>
                    <button
                      type="button"
                      onClick={() => handleOpenEditModal(selectedCapture)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 dark:border-teal-400/25 px-3 py-1.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-white/10"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      Edit Photo
                    </button>
                    {confirmDeleteId === selectedCapture.id ? (
                      <button
                        type="button"
                        disabled={deletingId === selectedCapture.id}
                        onClick={() => void handleConfirmDelete(selectedCapture.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-500 px-3 py-1.5 text-xs font-bold text-white"
                      >
                        {deletingId === selectedCapture.id ? 'Removing...' : 'Confirm Remove'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(selectedCapture.id)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-rose-300 dark:border-rose-500/30 px-3 py-1.5 text-xs font-semibold text-rose-700 dark:text-rose-300 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        Remove
                      </button>
                    )}
                  </>
                )}
                <button
                  type="button"
                  onClick={() => onSelectCapture(null)}
                  aria-label="Close inspection modal"
                  className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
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
                          className="inline-flex flex-wrap items-center rounded-lg border border-slate-300 dark:border-teal-400/20 bg-white dark:bg-[#07171C] p-0.5"
                        >
                          <button
                            type="button"
                            onClick={() => setAiProvider('gemini-4-hydrogen')}
                            className={`rounded-md px-2 py-1 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                              aiProvider === 'gemini-4-hydrogen'
                                ? 'bg-emerald-600 text-white'
                                : 'text-slate-600 dark:text-slate-300'
                            }`}
                          >
                            Gemini 4 Hydrogen
                          </button>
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
                            {formatProviderLabel(aiResult.provider)} ({aiResult.model})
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

              {/* Right: Structured AI Assessment, Highlights, Water Conditions & Verification */}
              <div className="lg:col-span-5 space-y-5">
                {(selectedCapture.ai_assessment ||
                  selectedCapture.discoloration_score !== undefined ||
                  selectedCapture.leaf_count !== undefined ||
                  selectedCapture.canopy_coverage_pct !== undefined) && (
                  <div className="rounded-xl estuarine-glass p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Structured AI Assessment
                      </h4>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          (selectedCapture.ai_assessment?.predicted_condition ??
                            selectedCapture.plant_condition ??
                            (selectedCapture.mangrove_status === 'HEALTHY' ? 'HEALTHY' : 'UNHEALTHY')) ===
                          'HEALTHY'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {selectedCapture.ai_assessment?.predicted_condition ??
                          selectedCapture.plant_condition ??
                          (selectedCapture.mangrove_status === 'HEALTHY' ? 'HEALTHY' : 'UNHEALTHY')}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Discoloration Score
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {(
                            selectedCapture.ai_assessment?.discoloration_score ??
                            selectedCapture.discoloration_score ??
                            0
                          ).toFixed(2)}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Confidence
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {Math.round(
                            (selectedCapture.ai_assessment?.confidence ?? selectedCapture.confidence) *
                              100
                          )}
                          %
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Leaf Count
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {selectedCapture.ai_assessment?.leaf_count ??
                            selectedCapture.leaf_count ??
                            '—'}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Canopy Coverage
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {selectedCapture.ai_assessment?.canopy_coverage ??
                            selectedCapture.canopy_coverage_pct ??
                            '—'}
                          %
                        </span>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-teal-400/10">
                      <span>Model Version</span>
                      <span className="font-mono font-semibold">
                        {selectedCapture.ai_assessment?.model_version ??
                          selectedCapture.model_version ??
                          'rhizoguard-edge-rgb-v1'}
                      </span>
                    </div>

                    {isEngineer && selectedCapture.ai_assessment?.raw_output && (
                      <div className="pt-1">
                        <button
                          type="button"
                          onClick={() => setShowRawOutput((prev) => !prev)}
                          className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700 dark:text-teal-300 hover:underline"
                        >
                          {showRawOutput ? (
                            <ChevronUp className="h-3.5 w-3.5" />
                          ) : (
                            <ChevronDown className="h-3.5 w-3.5" />
                          )}
                          {showRawOutput ? 'Hide raw_output JSON' : 'Inspect raw_output JSON'}
                        </button>
                        {showRawOutput && (
                          <pre className="mt-2 rounded-lg bg-slate-950 text-emerald-300 p-2.5 text-[10px] font-mono overflow-x-auto max-h-44">
                            {JSON.stringify(selectedCapture.ai_assessment.raw_output, null, 2)}
                          </pre>
                        )}
                      </div>
                    )}
                  </div>
                )}

                <div className="rounded-xl estuarine-glass p-4">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    {isEngineer ? 'AI Detection Boxes & Confidence' : 'Highlighted Areas in Photo'}
                  </h4>
                  <ul className="mt-3 space-y-2">
                    {selectedCapture.detections.map((det, idx) => (
                      <li
                        key={`${det.label}-${idx}`}
                        className="flex items-center justify-between gap-2 text-xs py-1.5 border-b last:border-b-0 border-slate-100 dark:border-teal-400/10"
                      >
                        <div className="min-w-0">
                          <span className="font-medium text-slate-800 dark:text-slate-100 capitalize block truncate">
                            {det.label.replace(/_/g, ' ')}
                          </span>
                          {det.category && (
                            <span className="font-mono text-[10px] text-slate-500 dark:text-slate-400">
                              {det.category}
                            </span>
                          )}
                        </div>
                        <span className="font-mono text-emerald-600 dark:text-emerald-400 font-semibold shrink-0">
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
      {/* Upload Rhizophora Photo Modal with Automatic AI Prediction (Ranger & Admin only) */}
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
                    Add Rhizophora apiculata Photo
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Upload a mangrove photo—AI automatically predicts Healthy vs Unhealthy indicators and generates structured care guidance.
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
              {/* Image Picker & Quick Samples */}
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
                      className={`rounded-md border px-2 py-0.5 transition-colors ${
                        uploadImageUrl === VISION_IMAGE_PATHS.HEALTHY
                          ? 'border-emerald-500 bg-emerald-500/20 text-emerald-800 dark:text-emerald-200 font-semibold'
                          : 'border-slate-300 dark:border-teal-400/25 text-slate-700 dark:text-slate-200 hover:bg-emerald-500/15'
                      }`}
                    >
                      Healthy Sample
                    </button>
                    <button
                      type="button"
                      onClick={() => setUploadImageUrl(VISION_IMAGE_PATHS.LEAF_DISCOLORATION)}
                      className={`rounded-md border px-2 py-0.5 transition-colors ${
                        uploadImageUrl === VISION_IMAGE_PATHS.LEAF_DISCOLORATION
                          ? 'border-amber-500 bg-amber-500/20 text-amber-800 dark:text-amber-200 font-semibold'
                          : 'border-slate-300 dark:border-teal-400/25 text-slate-700 dark:text-slate-200 hover:bg-amber-500/15'
                      }`}
                    >
                      Yellow Leaves Sample
                    </button>
                    <button
                      type="button"
                      onClick={() => setUploadImageUrl(VISION_IMAGE_PATHS.PHYSICAL_DAMAGE)}
                      className={`rounded-md border px-2 py-0.5 transition-colors ${
                        uploadImageUrl === VISION_IMAGE_PATHS.PHYSICAL_DAMAGE
                          ? 'border-rose-500 bg-rose-500/20 text-rose-800 dark:text-rose-200 font-semibold'
                          : 'border-slate-300 dark:border-teal-400/25 text-slate-700 dark:text-slate-200 hover:bg-rose-500/15'
                      }`}
                    >
                      Broken Root Sample
                    </button>
                    <button
                      type="button"
                      onClick={() => setUploadImageUrl(VISION_IMAGE_PATHS.LEAF_LOSS)}
                      className={`rounded-md border px-2 py-0.5 transition-colors ${
                        uploadImageUrl === VISION_IMAGE_PATHS.LEAF_LOSS
                          ? 'border-amber-500 bg-amber-500/20 text-amber-800 dark:text-amber-200 font-semibold'
                          : 'border-slate-300 dark:border-teal-400/25 text-slate-700 dark:text-slate-200 hover:bg-amber-500/15'
                      }`}
                    >
                      Thinning Leaves Sample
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

                <div className="h-44 sm:h-48 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-teal-400/20 bg-slate-900">
                  <img
                    src={uploadImageUrl}
                    alt="Selected Rhizophora apiculata preview"
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>

              {/* AI Vision Engine Selector */}
              <div>
                <label
                  htmlFor="upload-ai-model"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                >
                  AI Vision Engine
                </label>
                <select
                  id="upload-ai-model"
                  value={uploadAiProvider}
                  onChange={(e) => setUploadAiProvider(e.target.value as AiProviderTarget)}
                  className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3 py-2.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="auto">Auto (Gemini / GPT Astra / Claude Opus)</option>
                  <option value="gemini-4-hydrogen">Gemini 4 Hydrogen</option>
                  <option value="gpt-astra">GPT Astra</option>
                  <option value="claude-opus-5.5">Claude Opus 5.5</option>
                </select>
              </div>

              {/* Automatic AI Prediction Preview Panel */}
              <div
                aria-live="polite"
                className={`rounded-xl border p-4 space-y-3 transition-colors ${
                  predictingUpload
                    ? 'border-teal-400/30 bg-teal-500/5'
                    : uploadPrediction?.predictedCondition === 'UNHEALTHY'
                      ? 'border-amber-500/40 bg-amber-500/10'
                      : 'border-emerald-500/35 bg-emerald-500/10'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {predictingUpload ? (
                      <Loader2 className="h-4 w-4 animate-spin text-teal-600 dark:text-teal-300 shrink-0" />
                    ) : (
                      <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-300 shrink-0" />
                    )}
                    <span className="text-xs font-bold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                      AI Automatic Prediction
                    </span>
                  </div>

                  {!predictingUpload && uploadPrediction && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span
                        data-testid="ai-predicted-condition"
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          uploadPrediction.predictedCondition === 'HEALTHY'
                            ? 'bg-emerald-600 text-white'
                            : 'bg-amber-500 text-slate-950'
                        }`}
                      >
                        Predicted: {uploadPrediction.predictedCondition}
                      </span>
                      {uploadPrediction.mangroveStatus && (
                        <span className="rounded-full border border-slate-300 dark:border-teal-400/25 bg-white/80 dark:bg-[#07171C] px-2.5 py-0.5 text-[11px] font-semibold text-slate-800 dark:text-slate-100">
                          {formatHealthStatusLabel(uploadPrediction.mangroveStatus)}
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {predictingUpload ? (
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    Analyzing mangrove leaf coloration, canopy coverage, and stem indicators...
                  </p>
                ) : uploadPrediction ? (
                  <>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div className="rounded-lg bg-white/75 dark:bg-[#07171C]/80 px-2.5 py-2 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          Confidence
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {Math.round((uploadPrediction.confidence ?? 0) * 100)}%
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/75 dark:bg-[#07171C]/80 px-2.5 py-2 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          Discoloration Score
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {(uploadPrediction.discolorationScore ?? 0).toFixed(2)}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/75 dark:bg-[#07171C]/80 px-2.5 py-2 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          Leaf Count
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {uploadPrediction.leafCount ?? '—'}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/75 dark:bg-[#07171C]/80 px-2.5 py-2 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[10px] text-slate-500 dark:text-slate-400">
                          Canopy Coverage
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {uploadPrediction.canopyCoveragePct ?? '—'}%
                        </span>
                      </div>
                    </div>

                    {uploadPrediction.aiAnalysis?.summary && (
                      <p className="text-xs text-slate-800 dark:text-slate-100 leading-relaxed">
                        {uploadPrediction.aiAnalysis.summary}
                      </p>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                      <span>
                        Visual indicator prediction only (not a diagnosis) · Saves as{' '}
                        <strong>Unverified</strong> for ranger review.
                      </span>
                      <span className="font-mono font-semibold">
                        {uploadPrediction.modelVersion}
                      </span>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-slate-600 dark:text-slate-300">
                    Select or upload a mangrove photo above to run automatic AI classification.
                  </p>
                )}
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="upload-field-notes"
                    className="block text-xs font-semibold text-slate-700 dark:text-slate-200"
                  >
                    Field Observation Notes (Optional)
                  </label>
                  <button
                    type="button"
                    disabled={predictingUpload}
                    onClick={() =>
                      void runLiveUploadPrediction(uploadImageUrl, uploadAiProvider, uploadNotes)
                    }
                    className="text-[11px] font-semibold text-emerald-700 dark:text-teal-300 hover:underline disabled:opacity-50"
                  >
                    Re-run AI Preview
                  </button>
                </div>
                <textarea
                  id="upload-field-notes"
                  rows={2}
                  maxLength={400}
                  value={uploadNotes}
                  onChange={(e) => setUploadNotes(e.target.value)}
                  placeholder="e.g. yellowing lower leaves near Sector B boardwalk or broken prop roots"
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
                  disabled={uploading || predictingUpload}
                  className={`inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-xs font-bold text-white shadow-sm disabled:opacity-60 transition-colors ${
                    uploadPrediction?.predictedCondition === 'UNHEALTHY'
                      ? 'bg-amber-600 hover:bg-amber-500'
                      : 'bg-emerald-600 hover:bg-emerald-500'
                  }`}
                >
                  <Upload className="h-4 w-4" />
                  {uploading ? 'Analyzing & Saving...' : 'Analyze & Save Photo'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Edit Mangrove Photo Modal (Ranger & Admin only) */}
      {editingCapture && canReview && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-3 sm:p-6 no-print"
          role="dialog"
          aria-modal="true"
          aria-labelledby="edit-plant-modal-title"
        >
          <div className="w-full max-w-2xl max-h-[92vh] overflow-y-auto rounded-2xl bg-[#EFF6F4] dark:bg-[#081A20] border border-emerald-900/15 dark:border-teal-400/25 shadow-2xl">
            <div className="sticky top-0 z-10 flex items-center justify-between border-b border-emerald-900/10 dark:border-teal-400/15 bg-[#EFF6F4]/95 dark:bg-[#081A20]/95 backdrop-blur-md px-5 py-4">
              <div className="flex items-center gap-2.5">
                <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600/15 text-emerald-700 dark:text-emerald-300">
                  <Pencil className="h-4 w-4" />
                </div>
                <div>
                  <h3
                    id="edit-plant-modal-title"
                    className="text-base sm:text-lg font-bold text-slate-900 dark:text-slate-100"
                  >
                    Edit Mangrove Photo · {editingCapture.id}
                  </h3>
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    Update plant condition, observation notes, or replace the photo image.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEditingCapture(null)}
                aria-label="Close edit photo modal"
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitEdit(e)} className="p-5 space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => setEditCondition('HEALTHY')}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    editCondition === 'HEALTHY'
                      ? 'border-emerald-500 bg-emerald-500/15 ring-1 ring-emerald-500'
                      : 'border-slate-300 dark:border-teal-400/20 bg-white/60 dark:bg-[#0B2027]/70'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <Leaf className="h-4 w-4 text-emerald-600 dark:text-emerald-400" />
                    Healthy Mangrove
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    Marks this mangrove specimen as recovered or healthy baseline.
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setEditCondition('UNHEALTHY')}
                  className={`rounded-xl border p-3.5 text-left transition-all ${
                    editCondition === 'UNHEALTHY'
                      ? 'border-amber-500 bg-amber-500/15 ring-1 ring-amber-500'
                      : 'border-slate-300 dark:border-teal-400/20 bg-white/60 dark:bg-[#0B2027]/70'
                  }`}
                >
                  <div className="flex items-center gap-2 text-sm font-bold text-slate-900 dark:text-white">
                    <Sparkles className="h-4 w-4 text-amber-500" />
                    Unhealthy / Threatened
                  </div>
                  <p className="mt-1 text-xs text-slate-600 dark:text-slate-300">
                    Refreshes AI visual indicator &amp; rehabilitation care tips to save it.
                  </p>
                </button>
              </div>

              {editCondition === 'UNHEALTHY' && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="edit-stress-type"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      Visible Plant Stress
                    </label>
                    <select
                      id="edit-stress-type"
                      value={editUnhealthyType}
                      onChange={(e) =>
                        setEditUnhealthyType(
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
                      htmlFor="edit-ai-model"
                      className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                    >
                      AI Care Advisor Engine
                    </label>
                    <select
                      id="edit-ai-model"
                      value={editAiProvider}
                      onChange={(e) => setEditAiProvider(e.target.value as AiProviderTarget)}
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3 py-2.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="auto">Auto (Gemini / GPT Astra / Claude Opus)</option>
                      <option value="gemini-4-hydrogen">Gemini 4 Hydrogen</option>
                      <option value="gpt-astra">GPT Astra</option>
                      <option value="claude-opus-5.5">Claude Opus 5.5</option>
                    </select>
                  </div>
                </div>
              )}

              {/* Optional Photo Replacement */}
              <div className="rounded-xl border border-slate-200 dark:border-teal-400/20 bg-white/70 dark:bg-[#0B2027]/70 p-3.5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label
                    htmlFor="edit-photo-file"
                    className="text-xs font-semibold text-slate-800 dark:text-slate-200"
                  >
                    Replace Photo (Optional · JPEG / PNG / WebP)
                  </label>
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">Sample:</span>
                    <button
                      type="button"
                      onClick={() => setEditImageUrl(VISION_IMAGE_PATHS.HEALTHY)}
                      className="rounded-md border border-slate-300 dark:border-teal-400/25 px-2 py-0.5 text-slate-700 dark:text-slate-200 hover:bg-emerald-500/15"
                    >
                      Healthy
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditImageUrl(VISION_IMAGE_PATHS.LEAF_DISCOLORATION)}
                      className="rounded-md border border-slate-300 dark:border-teal-400/25 px-2 py-0.5 text-slate-700 dark:text-slate-200 hover:bg-amber-500/15"
                    >
                      Yellow Leaves
                    </button>
                  </div>
                </div>

                <input
                  id="edit-photo-file"
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  onChange={(e) => void handleEditFileSelected(e)}
                  className="block w-full text-xs text-slate-600 dark:text-slate-300 file:mr-3 file:rounded-lg file:border-0 file:bg-emerald-600 file:px-3 file:py-2 file:text-xs file:font-semibold file:text-white hover:file:bg-emerald-500 cursor-pointer"
                />

                <div className="h-44 sm:h-48 w-full overflow-hidden rounded-xl border border-slate-200 dark:border-teal-400/20 bg-slate-900">
                  <img
                    src={editImageUrl}
                    alt="Updated mangrove photo preview"
                    className="h-full w-full object-cover"
                  />
                </div>
              </div>

              <div>
                <label
                  htmlFor="edit-field-notes"
                  className="block text-xs font-semibold text-slate-700 dark:text-slate-200 mb-1"
                >
                  Observation &amp; Conservation Note
                </label>
                <textarea
                  id="edit-field-notes"
                  rows={2}
                  maxLength={400}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Update location details, damage inspection, or recovery progress..."
                  className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3.5 py-2.5 text-xs text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
              </div>

              {editError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-500/40 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-700 dark:text-rose-300"
                >
                  {editError}
                </div>
              )}

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  onClick={() => setEditingCapture(null)}
                  className="rounded-xl border border-slate-300 dark:border-teal-400/25 px-4 py-2.5 text-xs font-semibold text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-teal-950/50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={savingEdit}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-5 py-2.5 text-xs font-bold text-white shadow-sm disabled:opacity-60 transition-colors"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
};
