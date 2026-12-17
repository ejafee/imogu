import assert from 'node:assert/strict';
import {readFile,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import vm from 'node:vm';

// Exercise the packaged UI's real JS with synthetic permission/detector
// inputs. No browser profile, real camera/image, network, storage or audio.
const dist=new URL('../dist/',import.meta.url);
const read=name=>readFile(new URL(name,dist),'utf8');
const html=await read('index.html');
const app=await read('src/app.js');
const workerSource=await read('src/open-alert.js');
const worker=await import('data:text/javascript;base64,'+Buffer.from(workerSource).toString('base64'));
const faceSource=await read('src/face.js');
const realFace=await import('data:text/javascript;base64,'+Buffer.from(faceSource).toString('base64'));
const ids=[...html.matchAll(/\bid=["']([^"']+)["']/g)].map(match=>match[1]);

class Element {
  constructor() {
    this.handlers={};
    this.attrs={};
    this.dataset={};
    this.style={};
    this.classList={add(){},remove(){},toggle(){}};
    this.readyState=2;
    this.videoWidth=640;
    this.videoHeight=480;
    this.currentTime=0;
    this.srcObject=null;
    this.hidden=false;
    this.textContent='';
  }
  setAttribute(key,value){this.attrs[key]=value;}
  getAttribute(key){return this.attrs[key]??null;}
  removeAttribute(key){delete this.attrs[key];}
  addEventListener(name,handler,options){
    (this.handlers[name]??=[]).push({handler,signal:options?.signal});
  }
  async fire(name) {
    const event={type:name,target:this,preventDefault(){}};
    return Promise.all((this.handlers[name]??[]).filter(h=>!h.signal?.aborted).map(h=>h.handler(event)));
  }
  pause(){this.paused=true;}
  play(){this.paused=false;return Promise.resolve();}
  focus(){}
  replaceChildren(){}
  requestVideoFrameCallback(){return 1;}
  cancelVideoFrameCallback(){}
}

function deferred(){
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}

function harness(options={}){
  const nodes=new Map(ids.map(id=>[id,new Element()]));
  const document=new Element();
  const window=new Element();
  const video=nodes.get('video');
  if (options.videoPlay) video.play=options.videoPlay;
  document.getElementById=name=>nodes.get(name)??null;
  document.createTextNode=value=>({nodeValue:value});
  document.createElement=()=>new Element();
  document.documentElement=new Element();
  document.body=new Element();
  document.visibilityState='visible';
  window.isSecureContext=options.secure??true;
  let clock=0, currentReading='closed', inferenceDelay=0, seq=0;
  const tasks=new Map();
  const callbacks=new Map();
  const enqueue=(cb)=>{callbacks.set(++seq,cb);return seq;};
  const cancel=id=>callbacks.delete(id);
  const schedule=(fn,ms,repeat=false)=>{
    const id=++seq;
    tasks.set(id,{fn,at:clock+ms,ms,repeat});
    return id;
  };
  const clear=id=>tasks.delete(id);
  const advance=(time)=>{
    assert(time>=clock, 'fake browser clock must not run backward');
    clock=time;
    // Browser throttling can coalesce old intervals; callbacks still observe
    // their current wall-clock time. A stopped session removes later callbacks.
    for(const [id,entry] of [...tasks].sort((a,b)=>a[1].at-b[1].at)){
      if(!tasks.has(id)||entry.at>clock) continue;
      if(entry.repeat) entry.at=clock+entry.ms;
      else tasks.delete(id);
      entry.fn();
    }
  };
  video.requestVideoFrameCallback=enqueue;
  video.cancelVideoFrameCallback=cancel;
  const track=new Element();
  track.kind='video';
  track.readyState='live';
  const log={constraints:[],tracksStopped:0,modelStarted:0,modelStopped:0,beeps:0,quiet:0};
  track.stop=()=>{log.tracksStopped+=1;track.readyState='ended';};
  const stream={getTracks:()=>[track],getVideoTracks:()=>[track]};
  const detector={
    detectForVideo(){
      if(options.syntheticReadings) {clock+=inferenceDelay;return currentReading;}
      throw new Error('No camera frames should be fabricated by these lifecycle tests.');
    },
    close(){log.modelStopped+=1;}
  };
  const navigator={
    mediaDevices:{
      async getUserMedia(constraints){
        log.constraints.push(constraints);
        return options.camera?options.camera(stream):stream;
      }
    }
  };
  const face={
    ...realFace,
    async createLandmarker(){
      log.modelStarted+=1;
      return options.model?options.model(detector):detector;
    },
    createCalibration:()=>options.realCalibration?realFace.createCalibration():({values:[],thresholds:options.syntheticReadings
      ?{close:.022,slight:.032,open:.075}:null,since:null,last:null,progress:0}),
    readLandmarks(reading){
      if(typeof reading==='number') return {kind:'ready',aperture:reading};
      const aperture={closed:.016,slightly_open:.044,open:.11,borderline:.027}[reading];
      return aperture===undefined?{kind:reading}:{kind:'ready',aperture};
    },
    calibrate(...args){
      if(options.realCalibration) return realFace.calibrate(...args);
      throw new Error('This lifecycle test does not initialize calibration.');
    },
    classifyAperture:realFace.classifyAperture
  };
  const sound={createCue:()=>({unlock:async()=>true,play:()=>{log.beeps+=1;return true;},quiet:()=>{log.quiet+=1;},close(){}})};
  const __modules={'./open-alert.js':worker,'./face.js':face,'./sound.js':sound};
  const scope={
    __modules,document,navigator,window,console,
    AbortController,DOMException,performance:{now:()=>clock},
    requestAnimationFrame:enqueue,cancelAnimationFrame:cancel,setTimeout:(fn,ms)=>schedule(fn,ms),
    clearTimeout:clear,setInterval:(fn,ms)=>schedule(fn,ms,true),clearInterval:clear,
    isSecureContext:window.isSecureContext
  };
  const script=app.replace(/^\s*import\s+\{([^}]+)\}\s+from\s+['"]([^'"]+)['"]\s*;?/gm,
    (_,imports,source)=>'const {'+imports+'}=__modules['+JSON.stringify(source)+'];');
  vm.runInNewContext(script,scope,{filename:'dist/src/app.js'});
  const nextFrame=(time,reading,delay=0)=>{
    advance(time);
    const next=callbacks.entries().next().value;
    assert(next,'expected an active frame loop');
    const [id,cb]=next;
    callbacks.delete(id);
    currentReading=reading;
    inferenceDelay=delay;
    video.currentTime=time/1000;
    cb(time,{mediaTime:time/1000,presentedFrames:Math.floor(time/16),expectedDisplayTime:time});
    advance(clock);
  };
  return {nodes,document,window,track,stream,detector,log,nextFrame,callbacks,advance};
}

const cameraStart=m=>m.nodes.get('start').fire('click');
const stop=m=>m.nodes.get('stop').fire('click');
const preview=m=>m.nodes.get('video');
function hide(m){
  m.document.hidden=true;
  m.document.visibilityState='hidden';
  return m.document.fire('visibilitychange');
}

test('packaged release contains no demo, timer, scoring or browser persistence',async()=>{
  const face=await read('src/face.js');
  const sound=await read('src/sound.js');
  const authored=[app,workerSource,face,sound].join('\n');
  assert.doesNotMatch(html,/\bid=["'](?:timer|score|best|demo|streak|clear-best)["']/i);
  assert.doesNotMatch(html,/>\s*(?:Demo|Best score|Start timer|Streak)\s*</i);
  assert.doesNotMatch(authored,/\b(?:localStorage|sessionStorage|indexedDB|MediaRecorder|RTCPeerConnection|sendBeacon|WebSocket|XMLHttpRequest)\b/);
  assert.doesNotMatch([app,workerSource,sound].join('\n'),/\bfetch\s*\(|https?:\/\//);
  assert.match(html,/connect-src 'self'/);
  const official='https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
  assert.deepEqual(face.match(/https?:\/\/[^'"\s]+/g),[official]);
  assert.equal((face.match(/\bfetch\(/g)??[]).length,2);
  assert.match(face,/fetch\(new URL\('\.\.\/vendor\/model-profile\.json',import\.meta\.url\),options\)/);
  assert.match(face,/const reply = await fetch\(url,/);
  assert.match(face,/credentials:\s*'omit'/);
  assert.match(face,/referrerPolicy:\s*'no-referrer'/);
  assert.match(face,/redirect:\s*'error'/);
  assert.match(face,/crypto\.subtle\.digest\('SHA-256',bytes\)/);
  assert.match(face,/if \(hex !== sha256\) throw/);
  assert.doesNotMatch(face,/\b(?:method|body|headers)\s*:/);
  const profile=JSON.parse(await read('vendor/model-profile.json'));
  assert(['local','hosted'].includes(profile.mode));
  assert(/^[a-f0-9]{64}$/.test(profile.sha256));
  const model=new URL('vendor/mediapipe/face_landmarker.task',dist);
  if(profile.mode==='hosted') {
    await assert.rejects(()=>access(model));
    assert.match(html,/connect-src 'self' https:\/\/storage\.googleapis\.com/);
  } else {
    const contents=await readFile(model);
    assert.equal(contents.length,3758596);
    assert.equal(createHash('sha256').update(contents).digest('hex'),profile.sha256);
  }
  assert.match(app,/audio\s*:\s*false/);
  await assert.rejects(()=>access(new URL('src/scoring.js',dist)));
  assert.equal(workerSource,await readFile(new URL('../src/open-alert.js',import.meta.url),'utf8'));
});

test('permission denial does not load a model, start audio or keep a live preview',async()=>{
  const m=harness({camera:async()=>{throw new DOMException('Denied','NotAllowedError');}});
  assert.equal(m.log.constraints.length,0);
  await cameraStart(m);
  assert.equal(m.log.constraints.length,1);
  assert.equal(m.log.constraints[0].audio,false);
  assert.equal(m.log.modelStarted,0);
  assert.equal(m.log.beeps,0);
  assert.equal(preview(m).srcObject,null);
});

test('Stop ignores a late permission grant and immediately stops the returned track',async()=>{
  const permission=deferred();
  const m=harness({camera:()=>permission.promise});
  const started=cameraStart(m);
  assert.equal(m.log.constraints.length,1);
  await stop(m);
  permission.resolve(m.stream);
  await started;
  assert.equal(m.log.tracksStopped,1);
  assert.equal(m.log.modelStarted,0);
  assert.equal(m.log.beeps,0);
  assert.equal(preview(m).srcObject,null);
});

test('hiding a live session releases stream and model, and showing does not auto-start',async()=>{
  const m=harness();
  await cameraStart(m);
  assert.strictEqual(preview(m).srcObject,m.stream);
  assert.equal(m.log.modelStarted,1);
  await hide(m);
  assert.equal(m.log.tracksStopped,1);
  assert.equal(m.log.modelStopped,1);
  assert.equal(preview(m).srcObject,null);
  m.document.hidden=false;
  m.document.visibilityState='visible';
  await m.document.fire('visibilitychange');
  assert.equal(m.log.constraints.length,1);
  assert.equal(m.log.beeps,0);
});

test('model failure and a device track ending do not leave capture running',async()=>{
  const failed=harness({model:async()=>{throw new Error('Optional test stub failure');}});
  await cameraStart(failed);
  assert.equal(failed.log.modelStarted,1);
  assert.equal(failed.log.tracksStopped,1);
  assert.equal(preview(failed).srcObject,null);
  assert.equal(failed.log.beeps,0);

  const disconnected=harness();
  await cameraStart(disconnected);
  await disconnected.track.fire('ended');
  assert.equal(disconnected.log.tracksStopped,1);
  assert.equal(disconnected.log.modelStopped,1);
  assert.equal(preview(disconnected).srcObject,null);
  assert.equal(disconnected.log.beeps,0);
});

test('packaged app sends exactly one cue for a stable slight opening, with no camera used by tests',async()=>{
  const m=harness({syntheticReadings:true});
  await m.nodes.get('sound-toggle').fire('click');
  await cameraStart(m);
  for (const t of [100,205,310,415]) m.nextFrame(t,'slightly_open');
  assert.equal(m.log.beeps,0);
  m.nextFrame(520,'slightly_open');
  assert.equal(m.nodes.get('dashboard').dataset.state,'slightly_open');
  assert.equal(m.log.beeps,1);
  for(const t of [630,740,850]) m.nextFrame(t,'open');
  assert.equal(m.log.beeps,1);
  const stale=[...m.callbacks.values()][0];
  await hide(m);
  stale(1000,{mediaTime:1,presentedFrames:60});
  assert.equal(m.log.beeps,1);
  assert.equal(m.log.tracksStopped,1);
  assert.equal(m.callbacks.size,0);
});

test('packaged app does not cue during multiple faces, uncertain border or disabled audio',async()=>{
  const m=harness({syntheticReadings:true});
  await m.nodes.get('sound-toggle').fire('click');
  await cameraStart(m);
  for(const t of [100,205,310]) m.nextFrame(t,'slightly_open');
  m.nextFrame(415,'borderline'); // visual hysteresis, not evidence
  m.nextFrame(520,'multiple');
  assert.equal(m.nodes.get('dashboard').dataset.state,'multiple');
  for(const t of [625,730,835,940]) m.nextFrame(t,'open');
  assert.equal(m.log.beeps,0);
  await m.nodes.get('sound-toggle').fire('click');
  m.nextFrame(1045,'open');
  assert.equal(m.log.beeps,0);
  await m.track.fire('mute');
  assert.equal(m.log.tracksStopped,1);
  assert.equal(preview(m).srcObject,null);
});

test('slow distinct frames calibrate despite inference slower than live cue cutoff',async()=>{
  const m=harness({syntheticReadings:true,realCalibration:true});
  await m.nodes.get('sound-toggle').fire('click');
  await cameraStart(m);
  for(const t of [120,675,1230,1785,2340,2895,3450,4005]) m.nextFrame(t,.016,365);
  assert.equal(m.nodes.get('dashboard').dataset.state,'closed');
  assert.equal(m.log.beeps,0);
  assert.strictEqual(preview(m).srcObject,m.stream);
  for(const t of [4560,5115,5670,6225]) m.nextFrame(t,.11,365);
  assert.equal(m.log.beeps,0,'slow observations can display but must not fabricate a continuous alert');
  await stop(m);
  assert.equal(m.log.tracksStopped,1);
});

test('intermittent lost/uncertain frames still allow trustworthy calibration, never an opening cue',async()=>{
  const m=harness({syntheticReadings:true,realCalibration:true});
  await m.nodes.get('sound-toggle').fire('click');
  await cameraStart(m);
  for(const [t,reading] of [[100,.016],[290,.017],[450,'missing'],[650,.015],[820,'uncertain'],
    [1040,.016],[1250,.20],[1490,.015],[1680,'uncertain'],[1910,.015],[2200,.016],[2500,.015]]) {
    m.nextFrame(t,reading);
  }
  assert.equal(m.nodes.get('dashboard').dataset.state,'closed');
  assert.equal(m.log.beeps,0);
  await stop(m);
});

for(const mode of ['stalled','unreliable and open']){
  test('calibration times out with a reason, no sound and camera stopped: '+mode,async()=>{
    const m=harness({syntheticReadings:true,realCalibration:true});
    await m.nodes.get('sound-toggle').fire('click');
    await cameraStart(m);
    const late=[...m.callbacks.values()][0];
    if(mode!=='stalled'){
      for(let t=120,i=0;t<11900;t+=240,i++){
        m.nextFrame(t,[.22,'missing','uncertain'][i%3]);
      }
    }
    m.advance(11950);
    assert.strictEqual(preview(m).srcObject,m.stream);
    m.advance(15100);
    assert.equal(m.nodes.get('dashboard').dataset.state,'calibration_failed');
    assert.match(m.nodes.get('tip').textContent,/calibration couldn.t get enough reliable closed-lip frames/i);
    assert.match(m.nodes.get('tip').textContent,/camera stopped/i);
    assert.equal(m.nodes.get('start').hidden,false);
    assert.equal(m.log.beeps,0);
    assert.equal(m.log.tracksStopped,1);
    assert.equal(m.log.modelStopped,1);
    assert.equal(preview(m).srcObject,null);
    assert.equal(m.callbacks.size,0);
    late(15200,{mediaTime:15.2,presentedFrames:433});
    assert.equal(m.log.constraints.length,1,'stale callback must not reopen the camera');
    assert.equal(m.log.beeps,0);
  });
}
