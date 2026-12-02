import { createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { createReadStream } from 'node:fs';
import { createGzip } from 'node:zlib';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { projectRoot,basePath,buildLanding } from './build-flutter.mjs';
const port=Number(process.env.FATE_H5_PORT||8765),upstream=new URL(process.env.FATE_API_UPSTREAM||'http://127.0.0.1:8000');
if(!Number.isInteger(port)||port<1||port>65535||!['http:','https:'].includes(upstream.protocol))throw Error('Invalid local server settings');
const localUpstream=upstream.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(upstream.hostname);
if(!process.argv.includes('--skip-build'))await buildLanding();
const root=path.resolve(projectRoot,'site');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.webp':'image/webp','.ttf':'font/ttf','.otf':'font/otf','.woff2':'font/woff2','.mp4':'video/mp4'};
const compressible=new Set(['.html','.js','.mjs','.css','.json','.wasm','.svg','.ttf','.otf']);
function acceptedEncodings(header){
 const qualities=new Map();
 for(const part of String(header||'').toLowerCase().split(',')){
  const [name,...params]=part.trim().split(';');
  const quality=params.map(value=>value.trim()).find(value=>value.startsWith('q='));
  const parsed=quality===undefined?1:Number(quality.slice(2));
  const weight=Number.isFinite(parsed)&&parsed>=0&&parsed<=1?parsed:0;
  qualities.set(name,weight);
 }
 const weight=name=>qualities.get(name)??qualities.get('*')??0;
 const preferred=['br','gzip'].filter(name=>weight(name)>0).sort((a,b)=>weight(b)-weight(a));
 const identity=qualities.get('identity')??(qualities.get('*')===0?0:1);
 if(identity>0){preferred.push('identity');if(qualities.has('identity'))preferred.sort((a,b)=>weight(b)-weight(a));}
 return preferred;
}
// Cancelled font/video requests must release Windows file handles before a rebuild.
function sendFile(file,res,options,gzip=false){
 const stream=createReadStream(file,options);
 const encoder=gzip?createGzip({level:6}):null;
 res.once('close',()=>{stream.destroy();encoder?.destroy();});
 stream.once('error',()=>res.destroy());
 if(encoder){encoder.once('error',()=>res.destroy());stream.pipe(encoder).pipe(res);}
 else stream.pipe(res);
}
const server=createServer(async(req,res)=>{
 let url;try{url=new URL(req.url,'http://localhost');}catch{res.writeHead(400).end();return;}
 if(url.pathname.startsWith('/api/')||url.pathname==='/health'){
  const target=new URL(url.pathname+url.search,upstream),send=target.protocol==='https:'?httpsRequest:httpRequest;
  // Preserve the actual preview origin for the local API's same-origin checks.
  const localHost=[`127.0.0.1:${port}`,`localhost:${port}`].includes(req.headers.host);
  const host=localUpstream&&localHost?req.headers.host:target.host;
  const proxy=send(target,{method:req.method,headers:{...req.headers,host}},response=>{res.writeHead(response.statusCode||502,response.headers);response.pipe(res);});
  proxy.on('error',()=>{if(res.headersSent){res.destroy();return;}res.writeHead(503,{'Content-Type':'application/json'}).end(JSON.stringify({detail:'Service unavailable'}));});req.on('aborted',()=>proxy.destroy());req.pipe(proxy);return;
 }
 if(!['GET','HEAD'].includes(req.method)){res.writeHead(405).end();return;}
 if(basePath!=='/'&&url.pathname===basePath.slice(0,-1)){res.writeHead(302,{Location:basePath+url.search}).end();return;}
 if(basePath!=='/'&&(url.pathname==='/'||url.pathname==='/report.html')){res.writeHead(302,{Location:basePath+(url.pathname==='/report.html'?'report.html':'')+url.search}).end();return;}
 if(!url.pathname.startsWith(basePath)){res.writeHead(404).end();return;}
 let file;try{file=path.resolve(root,decodeURIComponent(url.pathname.slice(basePath.length))||'index.html');}catch{res.writeHead(400).end();return;}
 if(file!==root&&!file.startsWith(root+path.sep)){res.writeHead(403).end();return;}
 try{
  if((await stat(file)).isDirectory())file=path.join(file,'index.html');
  const info=await stat(file);
  const canCompress=compressible.has(path.extname(file))&&info.size>=1024;
  const preferences=acceptedEncodings(req.headers['accept-encoding']);
  const encodings=canCompress&&!req.headers.range?preferences:preferences.filter(name=>name==='identity');
  let encoding=null,encodedFile=null,encodedInfo=info,selected=false;
  for(const name of encodings){
   if(name==='identity'){selected=true;break;}
   try{const candidateFile=file+(name==='br'?'.br':'.gz'),candidate=await stat(candidateFile);if(candidate.isFile()){encoding=name;encodedFile=candidateFile;encodedInfo=candidate;selected=true;break;}}catch{}
   if(name==='gzip'){encoding=name;selected=true;break;}
  }
  if(!selected){res.writeHead(406,{'Vary':'Accept-Encoding'}).end();return;}
  const etag=`W/"${encodedInfo.size.toString(16)}-${encodedInfo.mtimeMs.toString(16)}${encoding?'-'+encoding:''}"`;
  const relative=path.relative(root,file).split(path.sep).join('/');
  const versionedAsset=/^engine\/[a-f0-9]{40}\//.test(relative)||/-[A-Za-z0-9_-]{8,}\.(?:js|css)$/.test(relative);
  const headers={'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':versionedAsset?'public, max-age=31536000, immutable':'no-cache',ETag:etag};
  if(canCompress)headers.Vary='Accept-Encoding';
  if(encoding)headers['Content-Encoding']=encoding;
  if(req.headers['if-none-match']===etag){res.writeHead(304,headers).end();return;}
  const range=req.headers.range;
  if(range&&path.extname(file)==='.mp4'){
   const match=/^bytes=(\d*)-(\d*)$/.exec(range);let start,end;
   if(match){start=match[1]?Number(match[1]):Math.max(0,info.size-Number(match[2]));end=match[1]?(match[2]?Math.min(Number(match[2]),info.size-1):info.size-1):info.size-1;}
   if(!match||!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||start>=info.size||end<start){res.writeHead(416,{'Content-Range':`bytes */${info.size}`}).end();return;}
   res.writeHead(206,{...headers,'Accept-Ranges':'bytes','Content-Range':`bytes ${start}-${end}/${info.size}`,'Content-Length':end-start+1});if(req.method==='HEAD')res.end();else sendFile(file,res,{start,end});return;
  }
  res.writeHead(200,{...headers,...(encoding==='gzip'&&!encodedFile?{}:{'Content-Length':encodedInfo.size}),...(path.extname(file)==='.mp4'?{'Accept-Ranges':'bytes'}:{})});if(req.method==='HEAD')res.end();else sendFile(encodedFile||file,res,undefined,encoding==='gzip'&&!encodedFile);
 }catch{if(!res.headersSent)res.writeHead(404).end();else res.destroy();}
});
server.listen(port,'127.0.0.1',()=>console.log(`FATE Flutter H5: http://127.0.0.1:${port}${basePath}`));
process.on('SIGINT',()=>server.close());process.on('SIGTERM',()=>server.close());
