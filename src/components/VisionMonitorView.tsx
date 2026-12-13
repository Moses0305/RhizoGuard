import { RecordDateFilter } from './RecordDateFilter';
import { inStationDateRange } from '../utils/recordDates';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DashboardDialog } from './DashboardDialog';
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
  Pencil,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  X,
} from 'lucide-react';
import type { DashboardViewMode } from '../services/dataService';
import {
  analyzePlantPhotoPreview,
  deletePlantCapture,
  type PhotoPredictionPreview,
  runAiAssessment,
  rescanSightingPeople,
  updatePlantCapture,
  uploadPlantPhoto,
} from '../services/aiClient';
import { VISION_IMAGE_PATHS } from '../services/seedData';
import type {
  AiAnalysisResult,
  AlertThresholds,
  AuditLogEntry,
  IncidentAlert,
  SensorReading,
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
import { WaterConditionAssessment } from './WaterConditionAssessment';
import { latestWaterReading } from '../utils/waterAssessment';
import { isPersonBox } from '../utils/personScan';
import { getStationId, STATIONS, type StationId } from '../utils/stations';

interface VisionMonitorViewProps {
  captures: VisionCapture[];
  alerts: IncidentAlert[];
  uploadRequested: boolean;
  onUploadRequestHandled: () => void;
  readings: SensorReading[];
  thresholds: AlertThresholds;
  simulation: boolean;
  accountStationId?: string;
  selectedCapture: VisionCapture | null;
  selectedCaptureReadOnly: boolean;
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
  { id: 'CANOPY_HEALTH', fieldLabel: 'Leaf health', engineerLabel: 'Canopy & Leaf Health' },
  { id: 'HUMAN_PRESENCE', fieldLabel: 'Human Activity', engineerLabel: 'Human Presence' },
  { id: 'PHYSICAL_DAMAGE', fieldLabel: 'Physical damage', engineerLabel: 'Physical Damage' },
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
        const maxDimension = 880;
        const scale = Math.min(1, maxDimension / Math.max(img.width, img.height));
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

function formatPhotoPercent(value: number | undefined, scale = 1) {
  return typeof value === 'number' && Number.isFinite(value) ? `${Math.round(value * scale)}%` : 'Unavailable';
}

function PhotoAssessmentSummary({ result }: { result: PhotoPredictionPreview }) {
  const healthy = result.predictedCondition === 'HEALTHY';
  const metrics = [
    { label: 'Discoloration', value: formatPhotoPercent(result.discolorationScore, 100) },
    { label: 'Estimated leaves', value: result.leafCount ?? 'Unavailable' },
    { label: 'Canopy coverage', value: formatPhotoPercent(result.canopyCoveragePct) },
  ];

  return (
    <section className="estuarine-glass p-4 space-y-3" aria-label="Automatic photo assessment" aria-live="polite">
      <div className="flex flex-wrap items-center gap-2">
        <strong className={`status-tag rounded-full px-2.5 py-1 text-xs ${healthy ? '' : 'text-amber-800 dark:text-amber-200'}`} data-tone={healthy ? undefined : 'warning'}>
          {healthy ? 'No visible stress flagged' : 'Possible stress flagged'}
        </strong>
        {!healthy && result.mangroveStatus && <span className="text-sm font-semibold">{formatHealthStatusLabel(result.mangroveStatus)}</span>}
      </div>
      <p className="text-sm text-[var(--muted)]">{result.aiAnalysis?.summary}</p>
      <p className="flex items-center gap-2 text-sm">
        <UserRound className="h-4 w-4 shrink-0" />
        {result.humanDetected ? 'Person detected · verify activity' : result.personScan ? 'No person detected' : 'Person detection unavailable for this preview'}
      </p>
      <dl className="grid grid-cols-1 min-[420px]:grid-cols-3 gap-2">
        {metrics.map(({ label, value }) => (
          <div key={label} className="rounded-lg bg-[var(--surface-alt)] px-3 py-2">
            <dt className="text-xs text-[var(--muted)]">{label}</dt>
            <dd className="font-mono text-sm font-semibold">{value}</dd>
          </div>
        ))}
      </dl>
      {Boolean(result.aiAnalysis?.recommended_actions.length) && (
        <div>
          <h4 className="text-sm font-semibold">Recommendations</h4>
          <ul className="list-disc pl-5 mt-1 space-y-1 text-sm text-[var(--muted)]">
            {result.aiAnalysis?.recommended_actions.map((action) => <li key={action}>{action}</li>)}
          </ul>
        </div>
      )}
      <p className="text-xs text-[var(--muted)]">These estimates can vary with lighting and camera angle. Confirm visible changes on site.</p>
    </section>
  );
}

export const VisionMonitorView: React.FC<VisionMonitorViewProps> = ({
  captures,
  alerts,
  uploadRequested,
  onUploadRequestHandled,
  readings,
  thresholds,
  simulation,
  accountStationId,
  selectedCapture,
  selectedCaptureReadOnly,
  viewMode,
  userRole,
  onSelectCapture,
  onUpdateVerification,
  onUploadCapture,
  onUpdateCapture,
  onDeleteCapture,
}) => {
  const [activeFilter, setActiveFilter] = useState<VisionCategoryFilter>('ALL');
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [modalShowBoxes, setModalShowBoxes] = useState(true);
  const [zoom, setZoom] = useState(1);
  const linkedAlerts = selectedCapture ? alerts.filter((alert) => alert.capture_id === selectedCapture.id) : [];
  useEffect(() => setZoom(1), [selectedCapture?.id]);
  const [showRawOutput, setShowRawOutput] = useState(false);
  const [notesDraft, setNotesDraft] = useState('');
  const [aiLoading, setAiLoading] = useState(false);
  const [scanningPeople, setScanningPeople] = useState<string | null>(null);
  const [personScanError, setPersonScanError] = useState<{ id: string; text: string } | null>(null);
  const [aiResult, setAiResult] = useState<AiAnalysisResult | null>(null);
  const [aiError, setAiError] = useState<string | null>(null);

  // Ranger & Admin Plant Photo Upload Modal State (AI auto-predicts Healthy vs Unhealthy)
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [uploadStationId, setUploadStationId] = useState<StationId | ''>('');
  const [uploadImageUrl, setUploadImageUrl] = useState<string>(VISION_IMAGE_PATHS.HEALTHY);
  const [uploadNotes, setUploadNotes] = useState('');
  const [uploadPrediction, setUploadPrediction] = useState<PhotoPredictionPreview | null>(null);
  const [predictingUpload, setPredictingUpload] = useState(false);
  const [readingUploadPhoto, setReadingUploadPhoto] = useState(false);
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
  const [editPrediction, setEditPrediction] = useState<{ imageUrl: string; result: PhotoPredictionPreview } | null>(null);
  const [editConditionChanged, setEditConditionChanged] = useState(false);
  const [readingEditPhoto, setReadingEditPhoto] = useState(false);
  const replacingEditPhoto = Boolean(editingCapture && editImageUrl !== editingCapture.image_url);
  const replacementPrediction = editPrediction?.imageUrl === editImageUrl ? editPrediction.result : null;
  const [editNotes, setEditNotes] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);

  // Inline Remove Photo Confirmation State
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const isEngineer = viewMode === 'engineer';
  const canReview = userRole === 'ADMIN' || userRole === 'PERSONNEL';
  const canEditSelected = canReview && !selectedCaptureReadOnly;

  const formatProviderLabel = (provider: string | undefined): string => {
    if (provider === 'local') return 'Built-in analysis';
    if (provider === 'gemini-4-hydrogen') return 'Gemini 4 Hydrogen';
    if (provider === 'claude-opus-5.5') return 'Claude Opus 5.5';
    return 'OpenAI';
  };

  const filteredCaptures = useMemo(
    () => filterVisionCaptures(captures, activeFilter).filter((capture) => inStationDateRange(capture.timestamp, from, through)),
    [captures, activeFilter, from, through]
  );

  const runLocalUploadPrediction = async (imageUrl: string, notes: string) => {
    const seq = ++predictionSeqRef.current;
    setPredictingUpload(true);
    setUploadPrediction(null);
    setUploadError(null);
    try {
      const preview = await analyzePlantPhotoPreview({
        imageDataUrl: imageUrl,
        localOnly: true,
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
    void runLocalUploadPrediction(uploadImageUrl, uploadNotes);
  }, [showUploadModal, uploadImageUrl]);

  useEffect(() => {
    if (!replacingEditPhoto) return;
    let cancelled = false;
    setEditError(null);
    void analyzePlantPhotoPreview({ imageDataUrl: editImageUrl, localOnly: true })
      .then((result) => {
        if (cancelled) return;
        setEditPrediction({ imageUrl: editImageUrl, result });
        if (!result.ok) setEditError(result.error ?? 'The replacement photo could not be analyzed.');
      })
      .catch(() => {
        if (!cancelled) setEditError('The replacement photo could not be analyzed.');
      });
    return () => { cancelled = true; };
  }, [replacingEditPhoto, editImageUrl]);

  const openModal = (capture: VisionCapture) => {
    setNotesDraft(capture.verification_notes ?? '');
    setModalShowBoxes(true);
    setShowRawOutput(false);
    setAiResult(capture.ai_care_tips ?? null);
    setAiError(null);
    onSelectCapture(capture);
  };


  async function handlePersonRescan(capture: VisionCapture) {
    setScanningPeople(capture.id);
    setPersonScanError(null);
    try {
      const response = await rescanSightingPeople(capture);
      if (!response.ok || !response.capture) {
        setPersonScanError({ id: capture.id, text: response.error ?? 'The person scan could not be saved.' });
        return;
      }
      onUpdateCapture?.(response.capture, response.auditLogs);
    } catch {
      setPersonScanError({ id: capture.id, text: 'The person scan could not be completed. Try again.' });
    } finally {
      setScanningPeople(null);
    }
  }

  const handleOpenUploadModal = () => {
    setUploadError(null);
    setUploadPrediction(null);
    setUploadImageUrl(VISION_IMAGE_PATHS.HEALTHY);
    setUploadNotes('');
    setUploadStationId(getStationId(accountStationId) ?? '');
    setShowUploadModal(true);
  };

  useEffect(() => {
    if (!uploadRequested || !canReview) return;
    handleOpenUploadModal();
    onUploadRequestHandled();
  }, [uploadRequested, canReview, onUploadRequestHandled]);

  const handleFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    if (!['image/jpeg', 'image/jpg', 'image/png', 'image/webp'].includes(file.type.toLowerCase())) {
      setUploadError('Please choose a JPEG, PNG, or WebP photo.');
      return;
    }
    setReadingUploadPhoto(true);
    try {
      const dataUrl = await resizeImageFileToDataUrl(file);
      setUploadImageUrl(dataUrl);
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Unable to process image.');
    } finally {
      setReadingUploadPhoto(false);
    }
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canReview || !uploadStationId || uploading || readingUploadPhoto || predictingUpload || !uploadPrediction?.ok) return;
    setUploadError(null);
    setUploading(true);
    try {
      const res = await uploadPlantPhoto({
        imageDataUrl: uploadImageUrl,
        personScan: uploadPrediction.personScan,
        notes: uploadNotes.trim() || undefined,
        stationId: uploadStationId,
        sensorSnapshot: latestWaterReading(readings, uploadStationId)?.calibrated,
        provider: 'local',
      });
      if (!res.ok || !res.capture) {
        setUploadError(res.error ?? 'Failed to analyze and upload photo.');
        return;
      }
      onUploadCapture?.(res.capture, res.auditLogs, res.newAlert);
      setShowUploadModal(false);
      openModal(res.capture);
    } catch {
      setUploadError('Could not connect to upload endpoint.');
    } finally {
      setUploading(false);
    }
  };

  const handleOpenEditModal = (capture: VisionCapture) => {
    setEditError(null);
    setEditPrediction(null);
    setEditConditionChanged(false);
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
    setReadingEditPhoto(true);
    try {
      const dataUrl = await resizeImageFileToDataUrl(file);
      setEditImageUrl(dataUrl);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : 'Unable to process image.');
    } finally {
      setReadingEditPhoto(false);
    }
  };

  const handleSubmitEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canReview || !editingCapture || readingEditPhoto || (replacingEditPhoto && !replacementPrediction?.ok)) return;
    setEditError(null);
    setSavingEdit(true);
    try {
      const res = await updatePlantCapture(
        editingCapture.id,
        {
          plantCondition: !replacingEditPhoto && editConditionChanged ? editCondition : undefined,
          mangroveStatus: !replacingEditPhoto && editConditionChanged && editCondition === 'UNHEALTHY'
            ? editUnhealthyType : undefined,
          notes: editNotes.trim(),
          imageDataUrl: replacingEditPhoto ? editImageUrl : undefined,
          provider: 'local',
        },
        editingCapture
      );
      if (!res.ok || !res.capture) {
        setEditError(res.error ?? 'Failed to save photo changes.');
        return;
      }
      onUpdateCapture?.(res.capture, res.auditLogs);
      if (replacingEditPhoto) {
        openModal(res.capture);
      } else if (selectedCapture?.id === res.capture.id) {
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
        provider: 'local',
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

  const filterLabel = (tab: typeof FILTER_TABS[number]) => isEngineer ? tab.engineerLabel : tab.fieldLabel;
  const activeCategory = filterLabel(FILTER_TABS.find((tab) => tab.id === activeFilter) ?? FILTER_TABS[0]);
  const filterOptions = FILTER_TABS.map((tab) => (
    <button key={tab.id} type="button" aria-pressed={activeFilter === tab.id}
      onClick={() => { setActiveFilter(tab.id); setFiltersOpen(false); }} className="control-option px-3 text-sm font-semibold">
      {filterLabel(tab)}
    </button>
  ));

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
          <h1 className="page-heading">
            {isEngineer ? 'Vision evidence' : 'Sightings'}
          </h1>
          <p className="page-description mt-2">
            {isEngineer
              ? 'Review gateway captures, field evidence, and recorded assessment metrics.'
              : 'Review field evidence and verify reported conditions at Tawsan Mangrove Forest Ecopark.'}
          </p>
          </div>
          {canReview && (
            <button
              type="button"
              onClick={handleOpenUploadModal}
              className="primary-action px-4 text-sm font-semibold"
            >
              <Upload className="h-4 w-4 shrink-0" />
              <span>Add sighting</span>
            </button>
          )}

        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="sighting-filter-tabs segmented-control" role="group" aria-label="Sighting categories">
            {filterOptions}
          </div>
          <button type="button" className="sighting-filter-trigger secondary-action px-3 text-sm"
            aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}>
            <SlidersHorizontal className="h-4 w-4" /> Filter · {activeCategory}
          </button>
          <RecordDateFilter from={from} through={through} onFrom={setFrom} onThrough={setThrough} />
          <span className="text-sm text-[var(--muted)]">{filteredCaptures.length} {filteredCaptures.length === 1 ? 'sighting' : 'sightings'}</span>
        </div>
      </div>

      {filtersOpen && (
        <DashboardDialog titleId="sighting-filters-title" onClose={() => setFiltersOpen(false)} width="max-w-sm">
          <div className="space-y-4 p-4">
            <div className="flex items-center justify-between gap-3">
              <h2 id="sighting-filters-title" className="section-heading">Sighting filters</h2>
              <button type="button" className="icon-control" aria-label="Close sighting filters" data-dialog-focus onClick={() => setFiltersOpen(false)}><X className="h-4 w-4" /></button>
            </div>
            <div className="sighting-filter-options grid gap-2" role="group" aria-label="Sighting categories">{filterOptions}</div>
          </div>
        </DashboardDialog>
      )}

      {/* Detection Gallery Grid */}
      {filteredCaptures.length === 0 ? (
        <div className="rounded-2xl estuarine-glass p-12 text-center space-y-2">
          <p className="text-base font-semibold text-slate-900 dark:text-slate-100">
            {activeFilter === 'ALL' ? 'No sightings recorded' : `No sightings in ${activeCategory.toLowerCase()}`}
          </p>
          <p className="text-sm text-slate-600 dark:text-slate-400 max-w-md mx-auto">
            New sightings will appear here when staff submit photos from the field.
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
        <div className="vision-gallery">
          {filteredCaptures.map((capture) => {
            const isCritical =
              capture.physical_damage_detected ||
              capture.mangrove_status === 'PHYSICAL_DAMAGE' ||
              (capture.mangrove_status === 'HUMAN_PRESENCE' && capture.verification_status === 'Confirmed Threat');
            const isObservation =
              capture.mangrove_status === 'HUMAN_PRESENCE' && !isCritical;
            const isHealthy = capture.mangrove_status === 'HEALTHY';

            const topBadgeStyles = isCritical
              ? 'bg-rose-800 text-white'
              : isObservation || capture.mangrove_status === 'UNASSESSED'
                ? 'bg-cyan-800 text-white'
                : isHealthy
                  ? 'bg-emerald-800 text-white'
                  : 'bg-amber-200 text-amber-950';

            return (
              <article
                key={capture.id}
                className="interactive-card estuarine-glass overflow-hidden flex flex-col justify-between"
              >
                <div className="p-2.5 pb-0">
                  {/* Top Photo + Color-Coded Sighting Badge */}
                  <div className="relative sighting-photo">
                    <VisionBoundingBoxOverlay
                      imageUrl={capture.image_url}
                      alt={`${formatHealthStatusLabel(capture.mangrove_status)} sighting`}
                      status={capture.mangrove_status}
                      detections={capture.uploaded_by_role ? capture.detections.filter(isPersonBox) : capture.detections}
                      showBoxes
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
                    {capture.human_detected && capture.mangrove_status !== 'HUMAN_PRESENCE' && (
                      <p className="status-tag mb-2 inline-flex items-center gap-1.5 px-2 py-1 text-xs font-semibold" data-tone="technical">
                        <UserRound className="h-4 w-4" /> Person detected
                      </p>
                    )}
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                        {capture.uploaded_by_role
                          ? `Uploaded by ${capture.uploaded_by_role === 'ADMIN' ? 'Admin' : 'Ranger'}${capture.uploaded_by_name ? ` · ${capture.uploaded_by_name}` : ''}`
                          : `Station capture · ${getCertaintyLabel(capture.confidence)}`}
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
                        {capture.ai_care_tips ? 'Photo assessment: ' : 'Field note: '}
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

                    <div className="mt-3 pt-3 border-t border-slate-100 dark:border-teal-400/10 flex flex-wrap gap-2 items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                      <span>{capture.station_id} · {formatFullTimestamp(capture.timestamp)} PHT</span>
                      {isEngineer && (
                        <span className="font-mono">
                          {capture.model_version ?? 'rhizoguard-vis-v1.0-mock'} · pH {capture.sensor_snapshot?.ph.toFixed(2) ?? 'Unavailable'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="mt-4 space-y-2.5 pt-3 border-t border-slate-100 dark:border-teal-400/10">
                    <div className="flex flex-wrap items-center justify-between gap-2">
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
                        className="primary-action px-3 text-xs font-semibold"
                      >
                        <Camera className="h-3.5 w-3.5" />
                        {capture.ai_care_tips
                          ? 'Review Assessment'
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
        <DashboardDialog titleId="inspection-modal-title" onClose={() => onSelectCapture(null)} width="max-w-6xl">
            <div className="dialog-heading inspection-heading sticky top-0 z-10 px-4 sm:px-5 py-3">
              <div className="min-w-0">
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
              <div className="inspection-tools flex flex-wrap items-center gap-2">
                {canEditSelected && (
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
              </div>
              <button type="button" onClick={() => onSelectCapture(null)} aria-label="Close inspection modal"
                data-dialog-focus className="inspection-close icon-control">
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 p-4 sm:p-5">
              {/* Left: High-res frame + highlight toggle */}
              <div className="lg:col-span-7 space-y-3">
                <div className="inspection-photo-stage" tabIndex={zoom > 1 ? 0 : undefined} aria-label="Photo viewer">
                <div style={{ width: `${100 * zoom}%` }}>
                <VisionBoundingBoxOverlay
                  imageUrl={selectedCapture.image_url}
                  alt={`Detailed inspection of ${formatHealthStatusLabel(selectedCapture.mangrove_status)}`}
                  status={selectedCapture.mangrove_status}
                  detections={selectedCapture.detections}
                  showBoxes={modalShowBoxes}
                  fit="contain"
                />
                </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-1" role="group" aria-label="Photo zoom">
                    <button type="button" className="icon-control" onClick={() => setZoom(zoom - .5)} disabled={zoom <= 1} aria-label="Zoom out">−</button>
                    <button type="button" className="secondary-action px-2 font-mono text-xs" onClick={() => setZoom(1)} aria-label="Reset photo zoom">{Math.round(zoom * 100)}%</button>
                    <button type="button" className="icon-control" onClick={() => setZoom(zoom + .5)} disabled={zoom >= 2} aria-label="Zoom in">+</button>
                  </div>
                  <button
                    type="button"
                    onClick={() => setModalShowBoxes((prev) => !prev)}
                    aria-pressed={modalShowBoxes}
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

                <section className="estuarine-glass p-4 space-y-2" aria-label="Person detection">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h4 className="flex items-center gap-2 font-semibold"><UserRound className="h-4 w-4" /> Person detection</h4>
                    {canEditSelected && <button type="button" className="secondary-action px-3 text-xs font-semibold"
                      onClick={() => void handlePersonRescan(selectedCapture)} disabled={scanningPeople !== null}>
                      {scanningPeople === selectedCapture.id ? 'Scanning…' : selectedCapture.person_scan_model ? 'Scan again' : 'Scan for people'}
                    </button>}
                  </div>
                  <p role="status" className="text-sm text-[var(--muted)]">{selectedCapture.human_detected
                    ? 'Person detected. Review the photo for evidence of activity or damage.'
                    : selectedCapture.person_scan_model ? 'No person detected in this scan.' : 'Scan this photo for visible people.'}</p>
                  {personScanError?.id === selectedCapture.id && <p role="alert" className="text-sm text-[var(--critical)]">{personScanError.text}</p>}
                </section>
                <section className="estuarine-glass p-4 space-y-3" aria-labelledby="sighting-record-heading">
                  <h4 id="sighting-record-heading" className="font-semibold">Sighting record</h4>
                  <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
                    <div><dt className="text-xs text-[var(--muted)]">Monitoring station</dt><dd>{selectedCapture.station_id}</dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">Reporter</dt><dd>{selectedCapture.uploaded_by_name ?? (selectedCapture.uploaded_by_role === 'ADMIN' ? 'Administrator' : selectedCapture.uploaded_by_role === 'PERSONNEL' ? 'Field ranger' : 'Station camera')}</dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">Review status</dt><dd>{getPlainVerificationLabel(selectedCapture.verification_status)}</dd></div>
                    <div><dt className="text-xs text-[var(--muted)]">Captured</dt><dd>{formatFullTimestamp(selectedCapture.timestamp)} PHT</dd></div>
                  </dl>
                  {selectedCapture.upload_notes && <p className="text-sm break-words"><strong>Field note</strong><br />{selectedCapture.upload_notes}</p>}
                  {linkedAlerts.length > 0 && (
                    <div className="border-t border-[var(--line)] pt-2">
                      <h5 className="text-xs font-semibold">Related alerts</h5>
                      <ul className="mt-1 space-y-2 text-sm">
                        {linkedAlerts.map((alert) => <li key={alert.id}><span className="status-tag mr-2 px-1.5 py-0.5 text-xs font-semibold" data-tone={alert.severity === 'observation' ? 'technical' : alert.severity}>{alert.severity}</span>{alert.title}</li>)}
                      </ul>
                    </div>
                  )}
                </section>
                {canReview && (
                  <div className="rounded-xl estuarine-glass p-4 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Sparkles className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                          Visual Indicator Assessment
                        </h4>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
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
                              Recommendations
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

                <details className="estuarine-glass p-4 text-sm">
                  <summary className="cursor-pointer font-semibold">Photo assessment references</summary>
                  <p className="mt-2 text-[var(--muted)]">
                    Use these published <em>Rhizophora apiculata</em> examples when checking visible stress in the field.
                  </p>
                  <ul className="mt-2 list-disc pl-5 text-[var(--accent-ink)]">
                    <li><a className="underline" href="https://journalajfar.com/index.php/AJFAR/article/view/393" target="_blank" rel="noreferrer">Healthy and spotted leaves in Palawan</a></li>
                    <li><a className="underline" href="https://doi.org/10.1002/ndr2.12287" target="_blank" rel="noreferrer">Leaf blight examples in Malaysia</a></li>
                    <li><a className="underline" href="https://atr.vsu.edu.ph/index.php/ATR/article/download/318/309/599#page=8" target="_blank" rel="noreferrer">Normal and drought-stressed seedlings</a></li>
                  </ul>
                </details>
              </div>

              {/* Right: Visible-condition estimates, Highlights, Water Conditions & Verification */}
              <div className="lg:col-span-5 space-y-5">
                {(selectedCapture.ai_assessment ||
                  selectedCapture.discoloration_score !== undefined ||
                  selectedCapture.leaf_count !== undefined ||
                  selectedCapture.canopy_coverage_pct !== undefined) && (
                  <div className="rounded-xl estuarine-glass p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                        Photo estimates
                      </h4>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                          selectedCapture.mangrove_status === 'HEALTHY'
                            ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                            : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                        }`}
                      >
                        {formatHealthStatusLabel(selectedCapture.mangrove_status)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-2.5 text-xs">
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Discoloration Score
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {formatPhotoPercent(selectedCapture.ai_assessment?.discoloration_score ?? selectedCapture.discoloration_score, 100)}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Model score
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {selectedCapture.mangrove_status === 'UNASSESSED' ? 'Unavailable' :
                            formatPhotoPercent(selectedCapture.ai_assessment?.confidence ?? selectedCapture.confidence, 100)}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Estimated leaf count
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {selectedCapture.ai_assessment?.leaf_count ??
                            selectedCapture.leaf_count ??
                            'Unavailable'}
                        </span>
                      </div>
                      <div className="rounded-lg bg-white/60 dark:bg-[#07171C]/70 p-2.5 border border-emerald-900/10 dark:border-teal-400/15">
                        <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                          Canopy Coverage
                        </span>
                        <span className="font-mono font-bold text-slate-900 dark:text-slate-100">
                          {formatPhotoPercent(selectedCapture.ai_assessment?.canopy_coverage ?? selectedCapture.canopy_coverage_pct)}
                        </span>
                      </div>
                    </div>

                    <div className="text-[11px] text-slate-600 dark:text-slate-300 flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70 dark:border-teal-400/10">
                      <span>Model Version</span>
                      <span className="font-mono font-semibold">
                        {selectedCapture.ai_assessment?.model_version ??
                          selectedCapture.model_version ??
                          'Unavailable'}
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

                <WaterConditionAssessment
                  key={selectedCapture.id}
                  capture={selectedCapture}
                  readings={readings}
                  thresholds={thresholds}
                  simulation={simulation}
                  showConductivity={isEngineer}
                />

                {canEditSelected ? (
                  <div className="rounded-xl estuarine-glass p-4">
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      {isEngineer ? 'LGU Verification & Thesis Evaluation' : 'Ranger & LGU Verification'}
                    </h4>
                    <p className="mt-1 text-xs text-slate-600 dark:text-slate-400">
                      AI reports visual indicators only (not a diagnosis). Confirm what you see on site so LGU records stay accurate.
                    </p>
                    {selectedCapture.human_detected && (
                      <p className="mt-1.5 text-[11px] font-medium text-cyan-700 dark:text-cyan-300">
                        Person detection flags an observation for field review.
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
        </DashboardDialog>
      )}
      {/* Upload Rhizophora Photo Modal with Automatic AI Prediction (Ranger & Admin only) */}
      {showUploadModal && canReview && (
        <DashboardDialog titleId="upload-plant-modal-title" onClose={() => setShowUploadModal(false)} width="max-w-2xl">
            <div className="dialog-heading sticky top-0 z-10 flex items-center justify-between px-4 sm:px-5 py-3">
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
                    Choose a station and photo to review visible indicators and suggested field checks.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowUploadModal(false)}
                aria-label="Close upload modal"
                data-dialog-focus
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitUpload(e)} className="p-5 space-y-4">
              <div className="space-y-1.5">
                <label htmlFor="upload-station" className="block text-sm font-semibold">Photo station</label>
                <select
                  id="upload-station"
                  required
                  disabled={uploading}
                  value={uploadStationId}
                  onChange={(event) => setUploadStationId(getStationId(event.target.value) ?? '')}
                  className="secondary-action w-full px-3 text-sm"
                >
                  <option value="" disabled>Select the station where the photo was taken</option>
                  {STATIONS.map(({ id, label }) => <option key={id} value={id}>{label} ({id})</option>)}
                </select>
              </div>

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

              <ol aria-label="Sighting submission progress" className="grid grid-cols-3 gap-2 text-xs font-semibold">
                <li className="status-tag px-2 py-2" data-tone="technical">1. Select photo</li>
                <li className="status-tag px-2 py-2" data-tone={predictingUpload ? 'technical' : undefined}>2. {predictingUpload ? 'Processing' : 'Review assessment'}</li>
                <li className="status-tag px-2 py-2" data-tone={uploading ? 'technical' : 'offline'}>3. {uploading ? 'Saving' : 'Save sighting'}</li>
              </ol>
              {predictingUpload ? (
                <p role="status" className="text-sm text-[var(--muted)]">Processing visible indicators…</p>
              ) : uploadPrediction && <PhotoAssessmentSummary result={uploadPrediction} />}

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
                      void runLocalUploadPrediction(uploadImageUrl, uploadNotes)
                    }
                    className="text-[11px] font-semibold text-emerald-700 dark:text-teal-300 hover:underline disabled:opacity-50"
                  >
                    Refresh Preview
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
                  disabled={uploading || !uploadStationId || readingUploadPhoto || predictingUpload || !uploadPrediction?.ok}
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
        </DashboardDialog>
      )}

      {/* Edit Mangrove Photo Modal (Ranger & Admin only) */}
      {editingCapture && canReview && (
        <DashboardDialog titleId="edit-plant-modal-title" onClose={() => setEditingCapture(null)} width="max-w-2xl">
            <div className="dialog-heading sticky top-0 z-10 flex items-center justify-between px-4 sm:px-5 py-3">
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
                data-dialog-focus
                className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-lg text-slate-600 hover:bg-slate-200 dark:text-slate-300 dark:hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <form onSubmit={(e) => void handleSubmitEdit(e)} className="p-5 space-y-4">
              {!replacingEditPhoto && <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => { setEditCondition('HEALTHY'); setEditConditionChanged(true); }}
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
                  onClick={() => { setEditCondition('UNHEALTHY'); setEditConditionChanged(true); }}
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
              </div>}

              {!replacingEditPhoto && editCondition === 'UNHEALTHY' && (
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
                      onChange={(e) => {
                        setEditConditionChanged(true);
                        setEditUnhealthyType(
                          e.target.value as
                            | 'LEAF_DISCOLORATION'
                            | 'LEAF_LOSS'
                            | 'PHYSICAL_DAMAGE'
                            | 'CANOPY_CHANGE'
                        );
                      }}
                      className="w-full rounded-xl border border-slate-300 dark:border-teal-400/25 bg-white dark:bg-[#07171C] px-3 py-2.5 text-xs font-medium text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-amber-500"
                    >
                      <option value="LEAF_DISCOLORATION">Yellowing / Leaf Discoloration</option>
                      <option value="LEAF_LOSS">Leaf Loss / Shedding</option>
                      <option value="PHYSICAL_DAMAGE">Broken Stem or Prop Roots</option>
                      <option value="CANOPY_CHANGE">Canopy Thinning / Stress</option>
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

              {replacingEditPhoto && replacementPrediction?.ok && (
                <PhotoAssessmentSummary result={replacementPrediction} />
              )}
              {replacingEditPhoto && !replacementPrediction && !editError && (
                <p role="status" className="text-sm text-[var(--muted)]">Analyzing replacement photo…</p>
              )}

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
                  disabled={savingEdit || readingEditPhoto || (replacingEditPhoto && !replacementPrediction?.ok)}
                  className="inline-flex items-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 px-5 py-2.5 text-xs font-bold text-white shadow-sm disabled:opacity-60 transition-colors"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  {savingEdit ? 'Saving...' : 'Save Changes'}
                </button>
              </div>
            </form>
        </DashboardDialog>
      )}
    </div>
  );
};
