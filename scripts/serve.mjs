import {createServer} from 'node:http';
import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {resolve,dirname,sep,extname} from 'node:path';
import {fileURLToPath} from 'node:url';
const root = resolve(dirname(fileURLToPath(import.meta.url)),'..','dist');
const types={'.html':'text/html; charset=utf-8','.css':'text/css; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8','.svg':'image/svg+xml','.wasm':'application/wasm','.json':'application/json','.task':'application/octet-stream'};
await stat(resolve(root,'index.html')).catch(() => {throw new Error('Run npm run assets and npm run build first.');});
const host='127.0.0.1',port=8788;
createServer(async (req,res) => {
  if (req.method!=='GET' && req.method!=='HEAD') {res.writeHead(405,{Allow:'GET, HEAD'}).end();return;}
  try {
    const url=new URL(req.url,'http://'+host);
    const pathname=decodeURIComponent(url.pathname);
    const file=resolve(root,'.'+(pathname==='/'?'/index.html':pathname));
    if(!file.startsWith(root+sep)){res.writeHead(404).end();return;}
    const info=await stat(file);
    if(!info.isFile()){res.writeHead(404).end();return;}
    res.writeHead(200,{
      'Content-Type':types[extname(file)]||'text/plain; charset=utf-8','Content-Length':info.size,
      'Cache-Control':'no-cache','Permissions-Policy':'camera=(self), microphone=()',
      'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff',
    });
    if(req.method==='HEAD')res.end();
    else createReadStream(file).on('error',()=>res.destroy()).pipe(res);
  } catch { res.writeHead(404).end(); }
}).listen(port,host,()=>console.log('imogu · open http://127.0.0.1:'+port+'/ (this computer only)'));
