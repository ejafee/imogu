import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
const source=await readFile(new URL('../src/face.js',import.meta.url),'utf8');
const {readLandmarks, createCalibration, calibrate, CALIBRATION_MS}=await import(
  'data:text/javascript;base64,'+Buffer.from(source).toString('base64'));

function face(innerGap=0.012) {
  const p=[];
  const place=(id,x,y)=>p[id]={x,y};
  place(13,.50,.65-innerGap/2);
  place(14,.50,.65+innerGap/2);
  place(61,.41,.65);
  place(291,.59,.65);
  place(1,.50,.50);
  place(33,.34,.40);
  place(263,.66,.40);
  place(152,.50,.83);
  place(10,.50,.29);
  return p;
}

const read=(p,width=640,height=480)=>readLandmarks({faceLandmarks:[p]},width,height);
const near=(a,b)=>assert(Math.abs(a-b)<1e-12,[a,b]);

test('reads a front-facing face and divides pixel lip opening by pixel mouth width',()=>{
  const s=read(face(.02));
  assert.equal(s.kind,'ready');
  near(s.aperture,.02*480/(.18*640));
  near(read(face(.02),1280,960).aperture,s.aperture);
  const secondFrame=face(.02).map(({x,y})=>({x:.5+(x-.5)*640/1280,y:.5+(y-.5)*480/720}));
  near(read(secondFrame,1280,720).aperture,s.aperture);
  assert(read(face(.04)).aperture > read(face(.01)).aperture);
});

test('gates missing faces, multiple distinct faces, and invalid landmarks',()=>{
  assert.equal(readLandmarks({},640,480).kind,'missing');
  assert.equal(readLandmarks({faceLandmarks:[face(),face()]},640,480).kind,'multiple');
  assert.equal(readLandmarks({faceLandmarks:[face()]},0,0).kind,'missing');
  assert.equal(read([]).kind,'uncertain');
  const p=face();
  p[13].x=NaN;
  assert.equal(read(p).kind,'uncertain');
});

test('rejects tiny, clipped, tilted, yawed, and implausibly open outlines',()=>{
  const tiny=face().map(({x,y})=>({x:.5+.19*(x-.5),y:.5+.19*(y-.5)}));
  const clipped=face(); clipped[61].x=.01;
  const roll=face(); roll[33].y=.20; roll[263].y=.75;
  const yaw=face(); yaw[1]={x:.58,y:.65};
  const huge=face(.45);
  for(const p of [tiny,clipped,roll,yaw,huge]) assert.equal(read(p).kind,'uncertain');
});

function probe(values,times,initial=createCalibration()) {
  return times.reduce((state,t,i)=>calibrate(state,{kind:'ready',aperture:values[i]??values[0]},t),initial);
}
test('calibration needs stable consecutive samples and the required duration',()=>{
  const n=Math.max(10,Math.ceil(CALIBRATION_MS/150)+1);
  const times=Array.from({length:n},(_,i)=>i*150);
  const first=probe([.013],times.slice(0,5));
  assert.equal(first.thresholds,null);
  const got=probe([.013,.015,.012,.014],times);
  assert(got.thresholds);
  near(got.progress,1);
  assert(Number.isFinite(got.thresholds.close));
  assert(Number.isFinite(got.thresholds.open));
  assert(got.thresholds.open>got.thresholds.close);
});

test('calibration breaks on a missing face, long gap, large opening or erratic pose',()=>{
  const first=probe([.013],[0,120,250,500]);
  assert.equal(calibrate(first,{kind:'missing'},600).progress,0);
  assert.equal(calibrate(first,{kind:'ready',aperture:.5},600).progress,0);
  assert.equal(calibrate(first,{kind:'ready',aperture:.013},900).progress,0);
  const m=Math.max(10,Math.ceil(CALIBRATION_MS/150)+1);
  const values=Array.from({length:m},(_,i)=>i%2?.065:.01);
  const noisy=probe(values,Array.from({length:m},(_,i)=>i*150));
  assert.equal(noisy.thresholds,null);
});
