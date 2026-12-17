import {createHash} from 'node:crypto';
import {readFile,mkdir,writeFile} from 'node:fs/promises';
import {gunzipSync} from 'node:zlib';
import {dirname,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)),'..');
const dest = resolve(repo,'vendor','mediapipe');
const lockText = await readFile(resolve(repo,'vendor.lock.json'),'utf8');
const lock = JSON.parse(lockText);
const hosted = process.argv.slice(2).includes('--hosted');
const accepted = new Set(Object.keys(lock.assets));
const sha = (buffer,kind='sha256',encoding='hex') => createHash(kind).update(buffer).digest(encoding);

async function get(url,maxBytes) {
  if (!url.startsWith('https://')) throw new Error('Expected a pinned HTTPS origin.');
  const response = await fetch(url,{signal:AbortSignal.timeout(120000),redirect:'error'});
  if (!response.ok) throw new Error('Download failed ('+response.status+'): '+url);
  const n = Number(response.headers.get('content-length'));
  if (n && n > maxBytes) throw new Error('Remote file larger than the verified package.');
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > maxBytes) throw new Error('Downloaded file larger than the verified package.');
  return data;
}
function archiveFiles(tgz) {
  const bytes=gunzipSync(tgz,{maxOutputLength:42_000_000});
  const files=new Map();
  for (let offset=0;offset+512<=bytes.length;) {
    const header=bytes.subarray(offset,offset+512);
    if (header.every(n => n===0)) break;
    const name=header.subarray(0,100).toString('utf8').replace(/\0.*$/s,'');
    const field=header.subarray(124,136).toString('ascii').replace(/\0.*$/s,'').trim();
    if (!/^[0-7]+$/.test(field)) throw new Error('Unexpected package header.');
    const size=Number.parseInt(field,8), start=offset+512, end=start+size;
    if (!Number.isSafeInteger(size)||end>bytes.length) throw new Error('Truncated package.');
    const relative=name.startsWith('package/') ? name.slice(8) : '';
    if ((header[156]===48||header[156]===0)&&accepted.has(relative)) {
      if (files.has(relative)) throw new Error('Unexpected duplicate file in package.');
      files.set(relative,bytes.subarray(start,end));
    }
    offset=start+Math.ceil(size/512)*512;
  }
  return files;
}
const [bundle,model]=await Promise.all([get(lock.runtime.source,26_000_000),hosted ? null : get(lock.model.source,5_000_000)]);
if ('sha512-'+sha(bundle,'sha512','base64')!==lock.runtime.registryIntegrity)
  throw new Error('MediaPipe runtime hash mismatch. Nothing written.');
if (model && sha(model)!==lock.model.sha256) throw new Error('Face Landmarker model hash mismatch. Nothing written.');
const staged=archiveFiles(bundle);
if (model) staged.set('face_landmarker.task',model);

for (const [name,digest] of Object.entries(lock.assets)) {
  if (hosted && name==='face_landmarker.task') continue;
  if (name.includes('..') || name.startsWith('/') || name.includes('\\'))
    throw new Error('Unsafe vendor lock asset path.');
  if (!staged.has(name) || sha(staged.get(name))!==digest)
    throw new Error('Asset hash mismatch: '+name+'. Nothing written.');
}
await mkdir(dest,{recursive:true});
for (const [name,data] of staged) {
  const target=resolve(dest,name);
  await mkdir(dirname(target),{recursive:true});
  await writeFile(target,data);
}
await writeFile(resolve(dest,'integrity.json'),lockText);
console.log('Verified MediaPipe '+lock.runtime.version+(hosted ? ' runtime for hosted model use.' : ' and the pinned Face Landmarker model.'));
