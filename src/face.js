// Pinned, same-origin MediaPipe. This module never sends camera frames to a server.
let runtimePromise;
export async function createLandmarker({signal} = {}) {
  signal?.throwIfAborted();
  runtimePromise ??= import('../vendor/mediapipe/vision_bundle.mjs').catch(err => {
    runtimePromise = undefined;
    throw err;
  });
  const {FaceLandmarker, FilesetResolver} = await runtimePromise;
  const wasm = new URL('../vendor/mediapipe/wasm', import.meta.url).href;
  const model = await getVerifiedModel(signal);
  const fileset = await FilesetResolver.forVisionTasks(wasm);
  signal?.throwIfAborted();
  return FaceLandmarker.createFromOptions(fileset, {
    baseOptions: {modelAssetBuffer: model, delegate: 'CPU'},
    runningMode: 'VIDEO',
    numFaces: 2,
    minFaceDetectionConfidence: 0.62,
    minFacePresenceConfidence: 0.62,
    minTrackingConfidence: 0.64,
    outputFaceBlendshapes: false,
    outputFacialTransformationMatrixes: false,
  });
}
// Only these immutable model bytes may come from an off-device origin. Webcam
// frames are passed directly to the local WASM function, never a fetch body.
const OFFICIAL_MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
export async function getVerifiedModel(signal) {
  const options = {signal, credentials:'omit', referrerPolicy:'no-referrer', redirect:'error'};
  const cfg = await fetch(new URL('../vendor/model-profile.json',import.meta.url),options);
  if (!cfg.ok) throw new Error('Local model manifest unavailable.');
  const {mode, sha256} = await cfg.json();
  if (!['local','hosted'].includes(mode) || !/^[a-f0-9]{64}$/.test(sha256) || !globalThis.crypto?.subtle)
    throw new Error('Invalid model manifest or missing integrity support.');
  const url = mode === 'hosted' ? OFFICIAL_MODEL : new URL('../vendor/mediapipe/face_landmarker.task',import.meta.url).href;
  const reply = await fetch(url,{...options,mode:mode==='hosted'?'cors':'same-origin'});
  if (!reply.ok) throw new Error('Face Landmarker download failed.');
  const bytes = await reply.arrayBuffer();
  if (bytes.byteLength !== 3758596) throw new Error('Unexpected Face Landmarker size.');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256',bytes));
  const hex = Array.from(digest,n=>n.toString(16).padStart(2,'0')).join('');
  if (hex !== sha256) throw new Error('Face Landmarker checksum mismatch.');
  return new Uint8Array(bytes);
}

const TOP = 13, BOTTOM = 14, LEFT = 61, RIGHT = 291, NOSE = 1;
const LEFT_EYE = 33, RIGHT_EYE = 263, CHIN = 152, BROW = 10;
const ratioDist = (a, b, w, h) => Math.hypot((a.x - b.x) * w, (a.y - b.y) * h);
const good = p => p && Number.isFinite(p.x) && Number.isFinite(p.y)
  && p.x > 0.025 && p.x < 0.975 && p.y > 0.025 && p.y < 0.975;

/** The API has its own confidence filters. Extra checks here only gate geometric plausibility. */
export function readLandmarks(result, width, height) {
  if (!width || !height) return {kind: 'missing'};
  const faces = result?.faceLandmarks;
  if (!Array.isArray(faces) || faces.length === 0) return {kind: 'missing'};
  if (faces.length !== 1) return {kind: 'multiple'};
  const points = faces[0];
  if (!Array.isArray(points)) return {kind: 'uncertain'};
  const top = points[TOP], bottom = points[BOTTOM], left = points[LEFT], right = points[RIGHT];
  const nose = points[NOSE], eyeL = points[LEFT_EYE], eyeR = points[RIGHT_EYE], chin = points[CHIN], brow = points[BROW];
  if (![top, bottom, left, right, nose, eyeL, eyeR, chin, brow].every(good)) return {kind: 'uncertain'};
  const span = ratioDist(left, right, width, height);
  const faceSize = ratioDist(chin, brow, width, height);
  const eyeSpan = ratioDist(eyeL, eyeR, width, height);
  const eyeHoriz = Math.abs(eyeL.x - eyeR.x) * width;
  const d1 = ratioDist(nose, left, width, height), d2 = ratioDist(nose, right, width, height);
  if (span < Math.max(12, width * .035) || faceSize < height * .23 ||
      span / faceSize > .70 || eyeSpan < span || eyeHoriz < eyeSpan * .78 ||
      Math.max(d1, d2) / Math.max(1, Math.min(d1, d2)) > 2.55) {
    return {kind: 'uncertain'};
  }
  const aperture = ratioDist(top, bottom, width, height) / span;
  return Number.isFinite(aperture) && aperture < 1.4 ? {kind: 'ready', aperture} : {kind: 'uncertain'};
}

export const CALIBRATION_MS = 1400;
const MEDIAN = array => {
  const s = [...array].sort((a,b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};
export const createCalibration = () => ({values: [], since: null, last: null, progress: 0, thresholds: null});

export function calibrate(base, measurement, now) {
  // The user is asked for a comfortable closed-lips sample, never to change breathing.
  if (measurement.kind !== 'ready' || !Number.isFinite(measurement.aperture) || measurement.aperture > .115) {
    return createCalibration();
  }
  const recent = base.last !== null && now > base.last && now - base.last <= 350;
  const start = recent ? base.since : now;
  const values = [...(recent ? base.values : []), measurement.aperture].slice(-35);
  const duration = now - start;
  const progress = Math.min(.99, duration / CALIBRATION_MS, values.length / 8);
  const next = {values, since: start, last: now, progress, thresholds: null};
  if (duration < CALIBRATION_MS || values.length < 8) return next;
  const median = MEDIAN(values), deviation = MEDIAN(values.map(value => Math.abs(value - median)));
  if (deviation > .013 || Math.max(...values) - Math.min(...values) > .047) {
    return {...createCalibration(), values: [measurement.aperture], since: now, last: now};
  }
  const close = Math.min(.13, median + Math.max(.007, deviation * 2 + .003));
  const slight = Math.min(.15, median + Math.max(.013, deviation * 3 + .005));
  const open = slight + .039;
  return {...next, progress: 1, thresholds: {close, slight, open}};
}

export function classifyAperture(aperture, thresholds, previous = 'uncertain') {
  if (!thresholds || !Number.isFinite(aperture)) return {reading: 'uncertain', alertable:false};
  if (aperture >= thresholds.open) return {reading: 'open', alertable:true};
  if (aperture >= thresholds.slight) return {reading: 'slightly_open', alertable:true};
  if (aperture <= thresholds.close) return {reading: 'closed', alertable:true};
  // Hysteresis can preserve the slight-opening display in the deadband, but
  // the alert logic must not consider such a frame definitely open or closed.
  if (previous === 'slightly_open' || previous === 'open') return {reading:'slightly_open',alertable:false};
  return {reading:'uncertain',alertable:false};
}
