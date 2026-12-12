import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { createInitialServerStore, registerUploadedPlantCapture, updateUploadedPlantCapture } from './aiBridge.ts';
import { VISION_IMAGE_PATHS } from '../services/seedData.ts';
import { filterVisionCaptures } from '../utils/telemetryLogic.ts';
import { PERSON_MODEL } from '../utils/personScan.ts';

test('person detections coexist with structural damage and are kept on plant-only edits', async () => {
  const store = createInitialServerStore();
  const scan = {
    model: PERSON_MODEL,
    detections: [
      { bbox: [220, 45, 335, 460], confidence: 0.88 },
      { bbox: [-1, 0, 8, 10], confidence: 0.99 },
    ],
  };
  const result = await registerUploadedPlantCapture(store, {
    imageDataUrl: VISION_IMAGE_PATHS.PHYSICAL_DAMAGE,
    plantCondition: 'UNHEALTHY',
    mangroveStatus: 'PHYSICAL_DAMAGE',
    personScan: scan,
  }, 'ADMIN', 'Test Admin', { RHIZOGUARD_AI_MODE: 'local' });
  assert.ok(result.capture);
  const capture = result.capture;
  assert.equal(capture.human_detected, true);
  assert.equal(capture.physical_damage_detected, true);
  assert.equal(capture.detections.filter((box) => box.category === 'HUMAN_PRESENCE').length, 1);
  assert.ok(filterVisionCaptures([capture], 'HUMAN_PRESENCE').includes(capture));
  assert.ok(filterVisionCaptures([capture], 'PHYSICAL_DAMAGE').includes(capture));
  assert.equal(result.newAlert?.severity, 'critical');

  const stale = await updateUploadedPlantCapture(store, capture.id, { personScan: scan, imageFingerprint: 'old' }, 'ADMIN', 'Test Admin', {});
  assert.equal(stale.status, 409);
  const edit = await updateUploadedPlantCapture(store, capture.id, { plantCondition: 'HEALTHY' }, 'ADMIN', 'Test Admin', {});
  assert.equal(edit.capture?.human_detected, true);
  assert.ok(edit.capture?.detections.some((box) => box.category === 'HUMAN_PRESENCE'));
  const rescanned = await updateUploadedPlantCapture(store, capture.id, {
    personScan: { model: PERSON_MODEL, detections: [] },
    imageFingerprint: createHash('sha256').update(capture.image_url).digest('hex'),
  }, 'ADMIN', 'Test Admin', {});
  assert.equal(rescanned.capture?.human_detected, false);
  assert.equal(rescanned.capture?.plant_condition, 'HEALTHY');
});
