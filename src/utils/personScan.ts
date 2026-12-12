import type { DetectionBox, VisionCapture } from '../types/telemetry';

export const PERSON_MODEL = 'coco-ssd-lite-mobilenet-v2';
export const PERSON_MIN_CONFIDENCE = 0.45;

export interface PersonScan {
  model: typeof PERSON_MODEL;
  detections: DetectionBox[];
}

export function isPersonBox(box: DetectionBox): boolean {
  return box.category === 'HUMAN_PRESENCE';
}

export function parsePersonScan(value: unknown): PersonScan | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const input = value as Partial<PersonScan>;
  if (input.model !== PERSON_MODEL || !Array.isArray(input.detections)) return undefined;
  const detections = input.detections.slice(0, 12).flatMap((box): DetectionBox[] => {
    if (!box || typeof box.confidence !== 'number' || box.confidence < PERSON_MIN_CONFIDENCE ||
      box.confidence > 1 || !Number.isFinite(box.confidence) || !Array.isArray(box.bbox) ||
      box.bbox.length !== 4 || !box.bbox.every(Number.isFinite)) return [];
    const [x1, y1, x2, y2] = box.bbox;
    if (x1 < 0 || y1 < 0 || x2 > 640 || y2 > 480 || x1 >= x2 || y1 >= y2) return [];
    return [{ label: 'Person', category: 'HUMAN_PRESENCE', confidence: box.confidence, bbox: [x1, y1, x2, y2] }];
  });
  return { model: PERSON_MODEL, detections };
}

export function applyPersonScan(capture: VisionCapture, scan: PersonScan | undefined): VisionCapture {
  if (!scan) return capture;
  const other = capture.detections.filter((box) => !isPersonBox(box));
  const previous = capture.person_scan_model ? [] : capture.detections.filter(isPersonBox);
  const people = scan.detections.length ? scan.detections : previous;
  return {
    ...capture,
    human_detected: people.length > 0 || (!capture.person_scan_model && capture.human_detected),
    person_scan_model: scan.model,
    detections: [...other, ...people],
  };
}
