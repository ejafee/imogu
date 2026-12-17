import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {getVerifiedModel} from '../src/face.js';
const url='https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
const fake=new Uint8Array(3758596);
const hash=createHash('sha256').update(fake).digest('hex');
test('hosted profile fetches only the pinned model with no referrer, credentials, or body',async mock=>{
  const calls=[];
  mock.mock.method(globalThis,'fetch',async (u,o)=>{
    calls.push({url:String(u),options:o});
    return calls.length===1?Response.json({mode:'hosted',sha256:hash}):new Response(fake);
  });
  assert.deepEqual(await getVerifiedModel(),fake);
  assert.equal(calls.length,2);
  assert.ok(calls[0].url.endsWith('/vendor/model-profile.json'));
  assert.equal(calls[1].url,url);
  assert.equal(calls[1].options.mode,'cors');
  for(const {options} of calls){
    assert.equal(options.credentials,'omit');
    assert.equal(options.referrerPolicy,'no-referrer');
    assert.equal(options.redirect,'error');
    assert.equal(options.method,undefined);
    assert.equal(options.body,undefined);
  }
});
test('corrupt model bytes fail integrity verification',async mock=>{
  let calls=0;
  mock.mock.method(globalThis,'fetch',async ()=>{
    calls++;
    return calls===1?Response.json({mode:'hosted',sha256:'f'.repeat(64)}):new Response(fake);
  });
  await assert.rejects(getVerifiedModel(),/checksum mismatch/);
  assert.equal(calls,2);
});
test('local mode points only to the app asset, not Google',async mock=>{
  let calls=0;
  mock.mock.method(globalThis,'fetch',async (u,o)=>{
    if(++calls===1)return Response.json({mode:'local',sha256:hash});
    assert.ok(String(u).endsWith('/vendor/mediapipe/face_landmarker.task'));
    assert.equal(o.mode,'same-origin');
    return new Response(fake);
  });
  assert.deepEqual(await getVerifiedModel(),fake);
  assert.equal(calls,2);
});
