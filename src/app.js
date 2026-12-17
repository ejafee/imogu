import {createOpenAlertState, updateOpenAlert, interruptOpenAlert} from './open-alert.js';
import {createLandmarker, readLandmarks, createCalibration, calibrate, classifyAperture} from './face.js';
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

let session = null;
let wantsSound = false, soundReady = false, soundGeneration = 0;
const cue = createCue();
const setText = (node,text) => { if (node.textContent !== text) node.textContent = text; };
const visual = {
  idle:['Ready','Start your camera to check your lips.'],
  requesting:['Waiting for camera','Allow the camera in your browser, or tap Stop camera to cancel.'],
  loading:['Loading tracker','The first camera start loads the local tracking model. Nothing is recorded.'],
  calibrating:['Calibrating','Face the camera and let your lips rest together if comfortable. Breathe normally.'],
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
    stream:null, detector:null, stopped:false, events:new AbortController(), raf:0, watchdog:0,
    lastFrame:0, lastVideo:-1, previous:'uncertain', calibration:createCalibration(), alert:newAlert(),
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
    s.raf=requestAnimationFrame(now => frame(s,now));
    s.watchdog=setInterval(() => handleStall(s,performance.now()),125);
    render('calibrating');
  } catch (error) {
    if (session===s) halt('error',cameraError(error,stage));
  }
}
function handleStall(s,now) {
  if (!current(s) || now-s.lastFrame <= MAX_GAP_MS) return;
  s.previous='uncertain';
  if (!s.calibration.thresholds) s.calibration=createCalibration();
  s.alert=interruptOpenAlert(s.alert,{timestampMs:now,reason:'camera_stall'});
  cue.quiet();
  render('missing','Camera frames paused. No alerts while tracking is unavailable.');
}
function accept(s,now,visualKind,alertable) {
  const reading=visualKind === 'multiple' ? 'uncertain' : visualKind;
  s.alert=updateOpenAlert(s.alert,{timestampMs:now,reading,alertable});
  if (!alertable || reading === 'uncertain' || reading === 'missing') cue.quiet();
  if (s.alert.openAlert && wantsSound && soundReady && current(s)) cue.play();
  render(visualKind);
}
function frame(s,now) {
  if (!current(s)) return;
  s.raf=requestAnimationFrame(next => frame(s,next));
  if (now-s.lastFrame < FRAME_MS || video.readyState<2 || video.currentTime===s.lastVideo) return;
  s.lastVideo=video.currentTime;
  try {
    const result=s.detector.detectForVideo(video,now);
    if (!current(s)) return;
    const done=performance.now();
    s.lastFrame=done;
    const measurement=done-now>MAX_GAP_MS
      ? {kind:'uncertain'} : readLandmarks(result,video.videoWidth,video.videoHeight);
    if (!s.calibration.thresholds) {
      s.calibration=calibrate(s.calibration,measurement,done);
      if (s.calibration.thresholds) {
        s.previous='uncertain';
        s.alert=newAlert();
        render('calibrating','Calibrated. Keep breathing normally while the next frame is checked.');
      } else {
        const why=measurement.kind;
        render('calibrating',why === 'multiple' ? 'One person only. Move other faces out of view to calibrate.' :
          why === 'missing' ? 'Move your face into view to calibrate.' :
          why === 'uncertain' ? 'Face the camera in good light to calibrate.' : undefined);
      }
      return;
    }
    const sample=measurement.kind==='ready'
      ? classifyAperture(measurement.aperture,s.calibration.thresholds,s.previous)
      : {reading:measurement.kind,alertable:false};
    s.previous=sample.reading;
    accept(s,done,sample.reading,sample.alertable);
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
