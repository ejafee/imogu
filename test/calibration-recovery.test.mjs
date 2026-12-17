import assert from 'node:assert/strict';
import {test} from 'node:test';
import {CALIBRATION_TIMEOUT_MS,createCalibration,calibrate,classifyAperture} from '../src/face.js';

const visible=aperture=>({kind:'ready',aperture});
const closed=(s,t,aperture=.016)=>calibrate(s,visible(aperture),t);
const play=(rows,state=createCalibration())=>rows.reduce(
  (s,[t,measurement])=>calibrate(s,typeof measurement==='number'?visible(measurement):{kind:measurement},t),state);

test('calibration exposes a 12–15 second upper bound for the camera lifecycle',()=>{
  assert(Number.isFinite(CALIBRATION_TIMEOUT_MS));
  assert(CALIBRATION_TIMEOUT_MS>=12000 && CALIBRATION_TIMEOUT_MS<=15000);
});

test('five reliable near-closed frames at a Windows-like sparse cadence can calibrate',()=>{
  const state=play([[0,.016],[450,.017],[900,.015],[1350,.016],[1800,.015],[2250,.016]]);
  assert(state.thresholds,'distinct, stable, slow frames must not erase progress');
  assert.equal(state.status,'ready');
  assert.equal(state.progress,1);
  assert.equal(classifyAperture(.016,state.thresholds).reading,'closed');
  assert.equal(classifyAperture(.06,state.thresholds).reading,'slightly_open');
});

test('intermittently missing or uncertain readings do not erase independent good samples',()=>{
  const early=play([[0,.016],[260,.015],[500,'uncertain'],[700,.014],[900,'missing']]);
  assert.equal(early.thresholds,null);
  const state=play([[1100,.016],[1260,'uncertain'],[1650,.015],[1900,.016]],early);
  assert(state.thresholds,'only the measured closed cluster should count');
  assert(state.thresholds.close < .035,'opening-biased or high aperture baseline is unsafe');
});

test('open and non-finite evidence never calibrate and cannot complete partial closure',()=>{
  const onlyOpen=play(Array.from({length:26},(_,i)=>[i*160,i%3===0?.11:i%3===1?.16:.22]));
  assert.equal(onlyOpen.thresholds,null);
  assert.equal(onlyOpen.count,0);
  for(const aperture of [-.04,NaN,Infinity]){
    const state=play([[0,aperture],[200,aperture],[500,aperture],[800,aperture],[1400,aperture],[1700,aperture]]);
    assert.equal(state.thresholds,null);
    assert.equal(state.count,0);
  }
  let partial=play([[0,.017],[290,.016],[580,.017]]);
  partial=play([[850,.17],[1300,.17],[1600,.17],[1900,'missing'],[2200,.18]],partial);
  assert.equal(partial.thresholds,null);
  assert(partial.count<=3,'invalid frames must never add evidence');
});

test('multiple faces reset the collection and old good samples age out',()=>{
  const early=play([[0,.014],[300,.016],[600,.015]]);
  const multi=calibrate(early,{kind:'multiple'},800);
  assert.equal(multi.thresholds,null);
  assert.equal(multi.count,0);
  assert.equal(closed(multi,1050).count,1);
  const resumed=closed(early,8000);
  assert.equal(resumed.thresholds,null);
  assert.equal(resumed.count,1,'samples from >6.5 seconds ago must not be reused');
});

test('duplicates and reordered observations cannot fabricate a stable cluster',()=>{
  let state=closed(createCalibration(),1000);
  for (let i=0;i<15;i++) state=closed(state,i%2?1000:850);
  assert.equal(state.thresholds,null);
  assert(state.count<=1);
  state=closed(state,1800);
  assert.equal(state.thresholds,null);
  assert(state.count<=2);
});

test('enough isolated good observations can calibrate, but too few cannot extrapolate through time',()=>{
  const s=play([[0,.016],[490,'missing'],[1000,'uncertain'],[1500,.015],[1800,'missing'],[3000,'uncertain']]);
  assert.equal(s.thresholds,null);
  assert(s.count<=2);
  assert(s.progress<1);
});
