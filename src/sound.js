// Short synthesized cue. No audio files, microphone, streams or saved settings.
export function createCue() {
  let context, node, gain;
  const quiet = () => {
    if (!node || !context) return;
    const now = context.currentTime;
    try {
      gain.gain.cancelScheduledValues(now);
      gain.gain.setTargetAtTime(.0001, now, .005);
      node.stop(now + .022);
    } catch {}
    node = null;
  };
  async function unlock() {
    if (!context) {
      const Context = window.AudioContext || window.webkitAudioContext;
      if (!Context) return false;
      try { context = new Context(); } catch { return false; }
    }
    if (context.state !== 'running') {
      try { await context.resume(); } catch { return false; }
    }
    return context.state === 'running';
  }
  function play() {
    if (!context || context.state !== 'running') return false;
    quiet();
    const osc = context.createOscillator();
    const level = context.createGain();
    const now = context.currentTime;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(525, now);
    osc.frequency.exponentialRampToValueAtTime(425, now + .17);
    level.gain.setValueAtTime(.0001, now);
    level.gain.exponentialRampToValueAtTime(.05, now + .036);
    level.gain.exponentialRampToValueAtTime(.0001, now + .21);
    osc.connect(level);
    level.connect(context.destination);
    osc.onended = () => {
      osc.disconnect();
      level.disconnect();
      if (node === osc) node = null;
    };
    node = osc; gain = level;
    osc.start(now);
    osc.stop(now + .22);
    return true;
  }
  return {unlock, play, quiet};
}
