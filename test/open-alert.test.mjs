import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
const source=await readFile(new URL('../src/open-alert.js',import.meta.url),'utf8');
const {createOpenAlertState,updateOpenAlert,interruptOpenAlert,resetOpenAlert,expireOpenAlert}
  =await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'));

const at=(s,t,reading='open',fields={})=>updateOpenAlert(s,{timestampMs:t,reading,...fields});
const add=(s,times,reading='open')=>times.reduce((a,t)=>at(a,t,reading),s);
const firstOpening=[0,250,500,750,1000,1250];
const slower=()=>createOpenAlertState({minOpenMs:1250,minClosedMs:250,maxGapMs:350});

test('plain initial state has no results, historical score, timer or fake data',()=>{
  const s=createOpenAlertState();
  assert.equal(s.status,'idle');
  assert.equal(s.openAlert,false);
  assert.equal(s.onsetMs,null);
  assert.equal(s.lastTimestampMs,null);
  for(const field of ['score','bestMs','currentMs','sessionBestMs']) assert(!(field in s));
  assert(Object.isFrozen(s)&&Object.isFrozen(s.config));
  assert.throws(()=>createOpenAlertState({minOpenMs:0}),TypeError);
});

test('one open alert after 1250ms of distinct, reliable visible opening',()=>{
  const initial=slower();
  const short=add(initial,[0,250,500,750,1000,1249]);
  assert.equal(short.openAlert,false);
  const triggered=at(short,1250);
  assert.equal(triggered.openAlert,true);
  assert.equal(add(triggered,[1500,1750,2000]).openAlert,false);
  assert.equal(short.openAlert,false);
});

test('uncertainty, multiple/absent faces classified missing, and long gaps reset evidence',()=>{
  const partial=add(slower(),[0,250,500,750,1000]);
  for(const reading of ['missing','uncertain','unknown']){
    const s=at(partial,1100,reading);
    assert.equal(s.openAlert,false);
    assert.equal(s.onsetMs,null);
    assert.equal(at(s,1250).openAlert,false);
  }
  assert.equal(at(partial,1250,'open',{facePresent:false}).status,'missing');
  assert.equal(at(partial,1350).openAlert,true); // maxGap is inclusive
  const late=at(partial,1351);
  assert.equal(late.openAlert,false);
  assert.equal(late.onsetMs,1351);
});

test('tracking glitches and momentary closure never re-arm a beep',()=>{
  let s=add(slower(),firstOpening);
  assert.equal(s.openAlert,true);
  for(const reading of ['missing','uncertain','closed']){
    s=at(s,s.lastTimestampMs+25,reading);
    assert.equal(s.openAlert,false);
    assert.equal(s.alerted,true);
    s=add(s,firstOpening.map(t=>t+s.lastTimestampMs+25));
    assert.equal(s.openAlert,false);
  }
});

test('a confirmed reclosure or fresh camera session re-arms one further beep',()=>{
  let s=add(slower(),firstOpening);
  s=add(s,[1300,1470,1550],'closed');
  assert.equal(s.alerted,false);
  s=add(s,firstOpening.map(t=>t+1600));
  assert.equal(s.openAlert,true);
  s=resetOpenAlert(s);
  assert.equal(s.alerted,false);
  assert.equal(s.openAlert,false);
  assert.equal(s.onsetMs,null);
  assert.equal(at(s,50).status,'interrupted');
});

test('stop, permission denial, hidden and late/duplicate callbacks cannot beep',()=>{
  const partial=add(slower(),[0,250,500,750,1000]);
  for(const reason of ['camera-stopped','permission-denied','page-hidden','track-ended']){
    const stopped=interruptOpenAlert(partial,{timestampMs:1100,reason});
    assert.equal(stopped.reason,reason);
    assert.equal(stopped.openAlert,false);
    assert.equal(stopped.onsetMs,null);
    const stale=at(stopped,1001);
    assert.equal(stale.openAlert,false);
    assert.equal(stale.lastTimestampMs,1100);
    const duplicate=at(stale,1100);
    assert.equal(duplicate.openAlert,false);
    assert.equal(duplicate.lastTimestampMs,1100);
    assert.equal(at(duplicate,1250).openAlert,false);
  }
  assert.equal(at(partial,Infinity).reason,'invalid-timestamp');
});

test('watchdog cannot create an alert from idle or an old camera frame',()=>{
  const partial=add(slower(),[0,250,500,750,1000]);
  assert.strictEqual(expireOpenAlert(partial,1350),partial);
  const stale=expireOpenAlert(partial,1351);
  assert.equal(stale.reason,'tracking-timeout');
  assert.equal(stale.onsetMs,null);
  assert.equal(stale.openAlert,false);
  assert.equal(at(stale,1300).openAlert,false);
  assert.equal(at(stale,1500).openAlert,false);
});

test('production defaults alert for sustained slight opening, without requiring a wide opening',()=>{
  const s=add(createOpenAlertState(),[0,100,250,419],'slightly_open');
  assert.equal(s.openAlert,false);
  assert.equal(at(s,420,'slightly_open').openAlert,true);
});

test('slight and wider opening constitute a single alert episode',()=>{
  let s=add(createOpenAlertState(),[0,100,200],'slightly_open');
  s=at(s,320,'open');
  assert.equal(s.openAlert,false);
  s=at(s,420,'open');
  assert.equal(s.openAlert,true);
  assert.equal(at(s,520,'slightly_open').openAlert,false);
});

test('hysteresis display without reliable evidence cannot accumulate or rearm a beep',()=>{
  let s=add(createOpenAlertState(),[0,125,250],'slightly_open');
  s=at(s,400,'slightly_open',{alertable:false});
  assert.equal(s.status,'slightly_open');
  assert.equal(s.onsetMs,null);
  assert.equal(s.openAlert,false);
  assert.equal(at(s,420,'open').openAlert,false);
  s=add(createOpenAlertState(),[0,200,420],'open');
  assert.equal(s.openAlert,true);
  for(const t of [510,700,850]) s=at(s,t,'closed',{alertable:false});
  assert.equal(s.alerted,true);
  s=add(s,[900,1050,1320],'open');
  assert.equal(s.openAlert,false);
  s=add(s,[1400,1600,1740],'closed');
  assert.equal(s.alerted,false);
  s=add(s,[1800,2000,2220],'slightly_open');
  assert.equal(s.openAlert,true);
});
