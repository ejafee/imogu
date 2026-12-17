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

export const CALIBRATION_MS = 1200;
export const CALIBRATION_TIMEOUT_MS = 14000;
export const CALIBRATION_WINDOW_MS = 6500;
export const CALIBRATION_MIN_SAMPLES = 5;
const CLOSED_SAMPLE_MAX = .085;
const MAX_BASELINE = .075;
const MAX_CLUSTER_DISTANCE = .016;

const MEDIAN = array => {
  const s = [...array].sort((a,b) => a - b);
  const i = s.length >> 1;
  return s.length % 2 ? s[i] : (s[i - 1] + s[i]) / 2;
};
export const createCalibration = () => ({
  samples:[], last:null, count:0, status:'waiting', progress:0, thresholds:null,
});

function closedCluster(samples) {
  if (!samples.length) return [];
  const center = MEDIAN(samples.map(sample => sample.aperture));
  return samples.filter(sample => Math.abs(sample.aperture-center)<=MAX_CLUSTER_DISTANCE);
}

export function calibrate(base, measurement, now) {
  if (!Number.isFinite(now) || now<0 || (base.last!==null && now<=base.last) || base.thresholds) return base;
  if (measurement.kind==='multiple') return {...createCalibration(), last:now, status:'multiple'};

  // Retain only geometry-validated, near-closed observations from a bounded
  // window. Missing/briefly blurry frames are not evidence, but needn't erase
  // an otherwise reliable view. An open observation never establishes a base.
  let samples = base.samples.filter(sample => now-sample.at<=CALIBRATION_WINDOW_MS);
  const aperture = measurement.aperture;
  const status = measurement.kind==='missing' ? 'missing'
    : measurement.kind!=='ready'||!Number.isFinite(aperture)||aperture<0 ? 'uncertain'
    : aperture>CLOSED_SAMPLE_MAX ? 'lips_open' : 'collecting';
  if (status==='collecting') samples=[...samples,{at:now,aperture}].slice(-64);

  const steady=closedCluster(samples);
  const count=steady.length;
  const span=count>1 ? steady.at(-1).at-steady[0].at : 0;
  const next={samples,last:now,count,status,progress:Math.min(.99,span/CALIBRATION_MS,count/CALIBRATION_MIN_SAMPLES),thresholds:null};
  if (status!=='collecting'||count<CALIBRATION_MIN_SAMPLES||span<CALIBRATION_MS) return next;

  // Don't finalize from old good frames while the newest observation is
  // questionable. Unstable/bimodal readings cannot dominate a baseline.
  const center=MEDIAN(steady.map(sample=>sample.aperture));
  const deviation=MEDIAN(steady.map(sample=>Math.abs(sample.aperture-center)));
  const recent=steady.filter(sample=>now-sample.at<=2300).length;
  if (steady.at(-1).at!==now || recent<2 || count/samples.length<.72 || center>MAX_BASELINE || deviation>.011) {
    return {...next,status:'unstable'};
  }
  const close = Math.min(.13, center + Math.max(.007, deviation * 2 + .003));
  const slight = Math.min(.15, center + Math.max(.013, deviation * 3 + .005));
  const open = slight + .039;
  return {...next,samples:[],progress:1,status:'ready',thresholds:{close,slight,open}};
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
