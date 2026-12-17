// Pure one-shot feedback for a reliably visible open mouth, not a breathing detector.
const DEFINITE = new Set(['open', 'slightly_open', 'closed']);
const kindOf = reading => reading==='open'||reading==='slightly_open'?'opening':reading;
const goodTime = value => typeof value === 'number' && Number.isFinite(value)
  && value >= 0 && value <= Number.MAX_SAFE_INTEGER;

export function createOpenAlertState({minOpenMs = 420, minClosedMs = 340, maxGapMs = 320} = {}) {
  if (![minOpenMs,minClosedMs,maxGapMs].every(value => goodTime(value) && value > 0)) {
    throw new TypeError('Open dwell, close dwell and maximum sample gap must be positive.');
  }
  return Object.freeze({
    config:Object.freeze({minOpenMs,minClosedMs,maxGapMs}),
    status:'idle',
    reason:null,
    openAlert:false,
    alerted:false,
    onsetMs:null,
    lastTimestampMs:null
  });
}

function breakEvidence(state,status,reason,timestampMs) {
  return Object.freeze({...state,status,reason,openAlert:false,onsetMs:null,lastTimestampMs:timestampMs});
}

/** Camera stopped, hidden, denied, muted or exhausted. Never emits a sound. */
export function interruptOpenAlert(state,{timestampMs,reason='interrupted'} = {}) {
  const fence=goodTime(timestampMs)?Math.max(state.lastTimestampMs??0,timestampMs):state.lastTimestampMs;
  return breakEvidence(state,'interrupted',reason,fence);
}

/** Start a new camera session without any prior evidence or alert latch. */
export function resetOpenAlert(state) {
  return Object.freeze({...breakEvidence(state,'idle',null,state.lastTimestampMs),alerted:false});
}

/** Optional foreground watchdog; has no ability to award time or emit a new alert. */
export function expireOpenAlert(state,timestampMs) {
  if (!goodTime(timestampMs) || state.onsetMs===null || state.lastTimestampMs===null
      || timestampMs-state.lastTimestampMs<=state.config.maxGapMs) return state;
  return interruptOpenAlert(state,{timestampMs,reason:'tracking-timeout'});
}

/**
 * Call once per new video frame using one monotonic clock. Missing/ambiguous
 * observations split continuity, and cannot rearm an already-alerted opening.
 * alertable:false preserves the display reading but invalidates timing for both opening and closing.
 * openAlert is a one-shot event on this update only: consume it here, never
 * from a render loop or watchdog. The caller authorizes any camera/sound action.
 */
export function updateOpenAlert(state,sample={}) {
  const {timestampMs,facePresent}=sample??{};
  if (!goodTime(timestampMs)) return interruptOpenAlert(state,{reason:'invalid-timestamp'});
  if (state.lastTimestampMs!==null && timestampMs<=state.lastTimestampMs) {
    return interruptOpenAlert(state,{reason:'nonmonotonic-sample'});
  }
  const status=facePresent===false||sample.reading==='missing'?'missing'
    : DEFINITE.has(sample.reading)?sample.reading:'uncertain';
  if (!DEFINITE.has(status) || sample.alertable===false) {
    return breakEvidence(state,status,sample.alertable===false ? 'reading-not-reliable' : null,timestampMs);
  }

  const gap=state.lastTimestampMs!==null && timestampMs-state.lastTimestampMs>state.config.maxGapMs;
  const kind=kindOf(status);
  const onsetMs=kindOf(state.status)===kind && state.onsetMs!==null && !gap?state.onsetMs:timestampMs;
  const elapsed=timestampMs-onsetMs;
  const openAlert=kind==='opening' && !state.alerted && elapsed>=state.config.minOpenMs;
  const closedLongEnough=status==='closed' && elapsed>=state.config.minClosedMs;
  return Object.freeze({
    ...state,status,onsetMs,lastTimestampMs:timestampMs,
    reason:gap?'tracking-gap':null,
    openAlert,
    alerted:closedLongEnough?false:state.alerted||openAlert
  });
}
