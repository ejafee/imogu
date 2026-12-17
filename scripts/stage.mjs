import {copyFile, mkdir, readFile, writeFile, rm} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {resolve,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)),'..'), output = resolve(root,'dist');
const base = resolve(root,'vendor','mediapipe');
const metadata = JSON.parse(await readFile(resolve(root,'vendor.lock.json'),'utf8'));
const hosted = process.argv.slice(2).includes('--hosted');
const scoped = Object.entries(metadata.assets).filter(([name]) => !(hosted && name==='face_landmarker.task'));
for (const [name, hash] of scoped) {
  const computed = createHash('sha256').update(await readFile(resolve(base,name))).digest('hex');
  if (computed !== hash) throw new Error(`MediaPipe asset digest changed: ${name}`);
}
// dist/ is generated from the explicit allowlist. Rebuild from scratch so a
// hosted deployment cannot inherit a previously downloaded model.
await rm(output,{recursive:true,force:true});
await mkdir(output,{recursive:true});
const html = await readFile(resolve(root,'index.html'),'utf8');
const policy = "connect-src 'self';";
if (hosted && !html.includes(policy)) throw new Error('No model CSP placeholder found.');
await writeFile(resolve(output,'index.html'), hosted
  ? html.replace(policy,"connect-src 'self' "+metadata.model.source+";")
  : html);
await copyFile(resolve(root,'style.css'),resolve(output,'style.css'));
const appAssets = ['assets/imogu.svg','src/app.js','src/face.js','src/open-alert.js','src/sound.js'];
for (const name of appAssets) {
  const target = resolve(output,name);
  await mkdir(dirname(target),{recursive:true});
  await copyFile(resolve(root,name),target);
}
await mkdir(resolve(output,'vendor','mediapipe'),{recursive:true});
const assets = scoped.map(([name]) => name);
await writeFile(resolve(output,'vendor/model-profile.json'),JSON.stringify({
  mode:hosted?'hosted':'local',sha256:metadata.model.sha256
})+'\n');
for (const name of assets) {
  const target=resolve(output,'vendor','mediapipe',name);
  await mkdir(dirname(target),{recursive:true});
  await copyFile(resolve(base,name),target);
}
console.log('imogu static site is ready in dist/ ('+(hosted?'official hosted model':'local verified model')+').');
