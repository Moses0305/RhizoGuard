import type { ObjectDetection } from '@tensorflow-models/coco-ssd';
import type { DetectionBox } from '../types/telemetry';
import { PERSON_MIN_CONFIDENCE, PERSON_MODEL, parsePersonScan, type PersonScan } from '../utils/personScan';

let modelPromise: Promise<ObjectDetection> | undefined;
let previous: { image: string; promise: Promise<PersonScan | undefined> } | undefined;
let pending: Promise<unknown> = Promise.resolve();

function loadModel() {
  modelPromise ??= Promise.all([
    import('@tensorflow/tfjs-core'),
    import('@tensorflow/tfjs-backend-webgl'),
    import('@tensorflow/tfjs-backend-cpu'),
    import('@tensorflow-models/coco-ssd'),
  ]).then(async ([tf, , , coco]) => {
    // Prefer WebGL for large photos. CPU remains available on field devices without it.
    await tf.ready();
    const modelUrl = new URL(import.meta.env.BASE_URL + 'models/person/model.json', window.location.origin).href;
    return coco.load({ base: 'lite_mobilenet_v2', modelUrl });
  }).catch((error: unknown) => {
    modelPromise = undefined;
    throw error;
  });
  return modelPromise;
}

export function scanPeople(imageUrl: string): Promise<PersonScan | undefined> {
  if (previous?.image === imageUrl) return previous.promise;
  const promise = pending.then(async () => {
    const image = new Image();
    if (!imageUrl.startsWith('data:')) image.crossOrigin = 'anonymous';
    image.src = imageUrl;
    await image.decode();
    const model = await loadModel();
    const detections = (await model.detect(image, 30, PERSON_MIN_CONFIDENCE))
      .flatMap((hit): DetectionBox[] => {
        if (hit.class !== 'person') return [];
        const [x, y, width, height] = hit.bbox;
        const sx = 640 / image.naturalWidth;
        const sy = 480 / image.naturalHeight;
        return [{
          label: 'Person', category: 'HUMAN_PRESENCE', confidence: hit.score,
          bbox: [
            Math.max(0, x * sx), Math.max(0, y * sy),
            Math.min(640, (x + width) * sx), Math.min(480, (y + height) * sy),
          ],
        }];
      });
    return parsePersonScan({ model: PERSON_MODEL, detections });
  }).catch(() => {
    if (previous?.promise === promise) previous = undefined;
    return undefined;
  });
  previous = { image: imageUrl, promise };
  pending = promise;
  return promise;
}
