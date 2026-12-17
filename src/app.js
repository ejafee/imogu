import {createOpenAlertState, updateOpenAlert, interruptOpenAlert} from './open-alert.js';
import {createLandmarker, readLandmarks, createCalibration, calibrate, classifyAperture, CALIBRATION_MIN_SAMPLES, CALIBRATION_TIMEOUT_MS} from './face.js';
import {createCue} from './sound.js';

const id = name => document.getElementById(name);
const root = id('dashboard'), video = id('video'), status = id('reading-text'), tip = id('tip');
const badge = id('badge-text'), camera = id('camera-state'), liveFrame = id('live-frame'), placeholder = id('placeholder');
const start = id('start'), stop = id('stop'), soundToggle = id('sound-toggle'), soundLabel = id('sound-label'), soundNote = id('sound-note');
const mouth = id('state-mouth');
const statusWord = document.createTextNode('');
const period = document.createElement('span'); period.textContent = '.';
status.replaceChildren(statusWord,period);

const FRAME_MS = 82;
const MAX_GAP_MS = 320;
const OPEN_CONFIRM_MS = 420;
const CLOSED_REARM_MS = 340;
const MAX_CAL_RESULT_MS = 2300;
const MAX_VISUAL_RESULT_MS = 1100;
const CAL_FRAME_QUIET_MS = 1300;
const LIVE_FRAME_QUIET_MS = 900;

let session = null;
let wantsSound = false, soundReady = false, soundGeneration = 0;
const cue = createCue();
const setText = (node,text) => { if (node.textContent !== text) node.textContent = text; };
const visual = {
  idle:['Ready','Start your camera to check your lips.'],
  requesting:['Waiting for camera','Allow the camera in your browser, or tap Stop camera to cancel.'],
  loading:['Loading tracker','The first camera start loads the local tracking model. Nothing is recorded.'],
  calibrating:['Calibrating','Face the camera and let your lips rest together if comfortable. Breathe normally.'],
  calibration_failed:['Try again','Calibration did not finish. The camera is off.'],
  ready:['Ready','Calibrated. Breathe normally while the next frame is checked.'],
  closed:['Closed','Lips look closed. Breathe normally.'],
  slightly_open:['Slightly open','Lips look slightly open. Breathe normally; use your nose if comfortable.'],
  open:['Open','Mouth looks open. Breathe normally; use your nose if comfortable.'],
  missing:['No face','Move one face into view to continue.'],
  multiple:['Multiple faces','Keep just one person in view. No alerts while multiple faces are visible.'],
  uncertain:['Unclear','Face the camera in good light. No sound while tracking is uncertain.'],
  error:['Camera unavailable','Start again when the camera is available.'],
  stopped:['Stopped','The camera is off.'],
};
const mouthPaths = {
  closed:'M44 51q19-10 40-6 21-4 40 6-21 8-40 8t-40-8',
  slightly_open:'M44 51q19-9 40-7 21-2 40 7-20 10-40 10t-40-10',
  open:'M44 51q19-13 40-11 21-2 40 11-18 23-40 23T44 51',
};
function render(kind, message) {
  const [label, prompt] = visual[kind] ?? visual.uncertain;
  root.dataset.state = kind;
  setText(badge, kind === 'requesting' ? 'Waiting' : kind === 'loading' ? 'Loading' : kind === 'error' ? 'Unavailable' : label);
  if (statusWord.nodeValue !== label) statusWord.nodeValue=label;
  setText(tip,message ?? prompt);
  const live = Boolean(session?.stream);
  setText(camera,live ? 'Live · local' : kind === 'requesting' ? 'Waiting' : 'Off');
  video.hidden = !live;
  liveFrame.hidden = !live;
  placeholder.hidden = live;
  start.hidden = Boolean(session);
  stop.hidden = !session;
  const shape = mouthPaths[kind] ?? mouthPaths.closed;
  if (mouth.getAttribute('d') !== shape) mouth.setAttribute('d',shape);
}
function renderSound(message) {
  soundToggle.setAttribute('aria-checked', String(wantsSound));
  setText(soundLabel,wantsSound ? 'Sound on' : 'Sound off');
  setText(soundNote,message ?? (wantsSound ? 'A short beep follows sustained lip opening.' : 'Optional soft beep when lips stay open. Visual reminders are always on.'));
}
soundToggle.addEventListener('click', async () => {
  const generation = ++soundGeneration;
  wantsSound = !wantsSound;
  if (!wantsSound) {
    soundReady = false;
    cue.quiet();
    renderSound();
    return;
  }
  renderSound('Enabling the optional sound…');
  const ready = await cue.unlock();
  if (generation !== soundGeneration || !wantsSound) return;
  soundReady = ready;
  if (!ready) wantsSound = false;
  renderSound(ready ? undefined : 'Sound wasn’t available in this browser. Visual reminders still work.');
});

const current = s => !!s && session === s && !s.stopped && !document.hidden;
const closeTracks = stream => stream?.getTracks().forEach(track => track.stop());
const newAlert = () => createOpenAlertState({minOpenMs:OPEN_CONFIRM_MS,minClosedMs:CLOSED_REARM_MS,maxGapMs:MAX_GAP_MS});
function halt(kind = 'stopped', message) {
  const s = session;
  session = null;
  if (s) {
    s.stopped = true;
    s.events.abort();
    cancelAnimationFrame(s.raf);
    if (s.videoCallback!==null) video.cancelVideoFrameCallback?.(s.videoCallback);
    clearInterval(s.watchdog);
    closeTracks(s.stream);
    try { s.detector?.close(); } catch {}
  }
  video.pause();
  video.srcObject = null;
  cue.quiet();
  render(kind,message);
}
function waitAtMost(work, ms, onLate) {
  return new Promise((resolve,reject) => {
    let expired=false;
    const timer=setTimeout(() => { expired=true; reject(new Error('Operation timed out.')); },ms);
    Promise.resolve(work).then(value => {
      clearTimeout(timer);
      if (expired) onLate?.(value);
      else resolve(value);
    },error => {
      clearTimeout(timer);
      if (!expired) reject(error);
    });
  });
}
function cameraError(e,stage) {
  if (/WebGL|activeTexture|GL context/i.test(e?.message ?? ''))
    return 'This browser’s graphics couldn’t process the camera. Try an up-to-date browser with WebGL support.';
  if (stage === 'permission') {
    if (e?.name === 'NotAllowedError' || e?.name === 'SecurityError') return 'Camera access was denied. Allow camera access for this site, then start again.';
    if (e?.name === 'NotFoundError' || e?.name === 'OverconstrainedError') return 'No compatible camera was found on this device.';
    if (e?.name === 'NotReadableError' || e?.name === 'AbortError') return 'The camera is busy or unavailable. Close other camera apps and retry.';
    return 'This browser couldn’t start the camera. Try opening imogu in a current browser.';
  }
  if (stage === 'video') return 'This browser couldn’t play the local camera preview. Start again to retry.';
  return 'On-device face tracking couldn’t load. Check the model files or reload the page and try again.';
}
async function startCamera() {
  if (session || document.hidden) return;
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    render('error','Camera access needs HTTPS or localhost. Open imogu in a secure browser tab.');
    return;
  }
  const s = {
    stream:null, detector:null, stopped:false, events:new AbortController(), raf:0, videoCallback:null, watchdog:0,
    lastFrame:0, lastVideo:-1, lastCaptureAt:null, calibrationDeadline:null,
    previous:'uncertain', calibration:createCalibration(), alert:newAlert(),
  };
  session=s;
  render('requesting');
  if (wantsSound) void cue.unlock().then(ready => { if (current(s) && wantsSound) soundReady=ready; });
  let stage='permission';
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio:false,
      video:{facingMode:'user',width:{ideal:640},height:{ideal:480},frameRate:{ideal:24,max:30}},
    });
    if (!current(s)) { closeTracks(stream); return; }
    s.stream=stream;
    for (const track of stream.getVideoTracks()) {
      const lost = () => {
        if (session===s) halt('error','Camera access paused or ended. Start again to reconnect.');
      };
      track.addEventListener('ended',lost,{signal:s.events.signal});
      track.addEventListener('mute',lost,{signal:s.events.signal});
    }
    stage='video';
    video.srcObject=stream;
    render('loading');
    await waitAtMost(video.play(),10000);
    if (!current(s)) return;
    stage='model';
    const detector = await waitAtMost(createLandmarker({signal:s.events.signal}),35000,late => late?.close());
    if (!current(s)) { detector.close(); return; }
    s.detector=detector;
    s.lastFrame=performance.now();
    s.calibrationDeadline=s.lastFrame+CALIBRATION_TIMEOUT_MS;
    scheduleFrame(s);
    s.watchdog=setInterval(() => handleStall(s,performance.now()),125);
    render('calibrating');
  } catch (error) {
    if (session===s) halt('error',cameraError(error,stage));
  }
}
const calibrationTip = {
  waiting:'Face the camera and let your lips rest together if comfortable. Breathe normally.',
  missing:'Move closer and center your face in the camera.',
  multiple:'Keep one person in view. No calibration samples count while other faces are visible.',
  uncertain:'Face the camera at eye level and move into better light.',
  lips_open:'Let your lips rest together if comfortable. Keep breathing normally.',
  unstable:'The lip position is unclear. Face the camera in good light and breathe normally.',
};
function showCalibration(state) {
  if (state.status==='collecting' && state.count>0) {
    const views = Math.min(state.count,CALIBRATION_MIN_SAMPLES);
    const detail = state.count>=CALIBRATION_MIN_SAMPLES
      ? 'Good view. Keep your lips relaxed until the next check.'
      : 'Got '+views+' of '+CALIBRATION_MIN_SAMPLES+' clear closed-lip views. Keep breathing normally.';
    render('calibrating',detail);
  } else {
    render('calibrating',calibrationTip[state.status] ?? calibrationTip.waiting);
  }
}
function calibrationExpired(s,now) {
  if (s.calibration.thresholds || now<s.calibrationDeadline) return false;
  const tip = s.calibration.status==='lips_open'
    ? 'Let your lips rest together if comfortable, then start again.'
    : s.calibration.status==='multiple'
      ? 'Keep just one face in the frame, then start again.'
      : 'Face the camera in good light and select Start camera to retry.';
  halt('calibration_failed','Calibration couldn’t get enough reliable closed-lip frames. Camera stopped. '+tip);
  return true;
}
function scheduleFrame(s) {
  // Use decoded-frame callbacks if available; rAF timestamps are not the
  // start time of inference, particularly when a main-thread callback ran late.
  if (typeof video.requestVideoFrameCallback==='function' && typeof video.cancelVideoFrameCallback==='function') {
    s.videoCallback=video.requestVideoFrameCallback((_,data)=>{
      s.videoCallback=null;
      frame(s,data?.presentedFrames ?? data?.mediaTime ?? video.currentTime);
    });
  } else {
    s.raf=requestAnimationFrame(()=>frame(s,video.currentTime));
  }
}
function handleStall(s,now) {
  if (!current(s) || calibrationExpired(s,now)) return;
  const gap=now-s.lastFrame;
  if (!s.calibration.thresholds) {
    // Keep the bounded calibration window intact when the next valid frame is
    // late. Only the true deadline, an unsafe view or the rolling window prune it.
    if (gap>CAL_FRAME_QUIET_MS) render('calibrating','Waiting for a fresh camera frame. Keep your face in view.');
    return;
  }
  if (gap<=MAX_GAP_MS) return;
  s.previous='uncertain';
  s.alert=interruptOpenAlert(s.alert,{timestampMs:now,reason:'camera_stall'});
  cue.quiet();
  if (gap>LIVE_FRAME_QUIET_MS) render('missing','Camera frames paused. No alerts while tracking is unavailable.');
}
function accept(s,at,visualKind,alertable,slow) {
  const reading=visualKind==='multiple'?'uncertain':visualKind;
  s.alert=updateOpenAlert(s.alert,{timestampMs:at,reading,alertable});
  if (!alertable || reading==='uncertain' || reading==='missing') cue.quiet();
  if (s.alert.openAlert && wantsSound && soundReady && current(s)) cue.play();
  const definite=visualKind==='closed'||visualKind==='slightly_open'||visualKind==='open';
  const hint=slow && definite ? visual[visualKind][1]+' Frames are slow, so sound reminders are paused.' : undefined;
  render(visualKind,hint);
}
function frame(s, frameId) {
  if (!current(s)) return;
  const now=performance.now();
  if (calibrationExpired(s,now)) return;
  scheduleFrame(s);
  if (now-s.lastFrame<FRAME_MS || video.readyState<2 || frameId===s.lastVideo) return;
  s.lastVideo=frameId;
  try {
    const start=performance.now();
    const previousStart=s.lastCaptureAt;
    s.lastCaptureAt=start;
    const result=s.detector.detectForVideo(video,start);
    if (!current(s)) return;
    const done=performance.now();
    s.lastFrame=done;
    if (calibrationExpired(s,done)) return;

    const elapsed=done-start;
    const calibrating=!s.calibration.thresholds;
    const available=elapsed<=(calibrating?MAX_CAL_RESULT_MS:MAX_VISUAL_RESULT_MS);
    const observation=available
      ? readLandmarks(result,video.videoWidth,video.videoHeight)
      : {kind:'uncertain'};
    if (calibrating) {
      s.calibration=calibrate(s.calibration,observation,start);
      if (s.calibration.thresholds) {
        s.previous='uncertain';
        s.alert=newAlert();
        render('ready');
      } else {
        showCalibration(s.calibration);
      }
      return;
    }

    // A slow calculation can still offer a recent visual cue, but never
    // provides continuous evidence for sound. Gate both opening and reclosure.
    const slow=elapsed>MAX_GAP_MS || (previousStart!==null && start-previousStart>MAX_GAP_MS);
    const sample=observation.kind==='ready'
      ? classifyAperture(observation.aperture,s.calibration.thresholds,s.previous)
      : {reading:observation.kind,alertable:false};
    s.previous=slow?'uncertain':sample.reading;
    accept(s,start,sample.reading,sample.alertable&&!slow,slow);
  } catch (error) {
    const graphics=/WebGL|activeTexture|GL context/i.test(error?.message ?? '');
    halt('error',graphics ? cameraError(error,'inference') : 'On-device tracking stopped. Start the camera to retry.');
  }
}

start.addEventListener('click',startCamera);
stop.addEventListener('click',() => halt());
document.addEventListener('visibilitychange',() => {
  if (!document.hidden) return;
  cue.quiet();
  if (session) halt('stopped','The camera stopped when this tab was hidden. Start again to resume.');
});
window.addEventListener('pagehide',() => {
  cue.quiet();
  if (session) halt();
});
renderSound();
render('idle');
