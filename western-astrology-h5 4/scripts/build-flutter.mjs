import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { brotliCompressSync, brotliDecompressSync, constants, gzipSync } from 'node:zlib';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';
import { parseEnv } from 'node:util';
import { build as viteBuild } from 'vite';
import { transform as transformJavaScript } from 'esbuild';

export const projectRoot=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
export const flutterRoot=path.join(projectRoot,'web-client');
const cached=path.join(homedir(),'.cache','fate-sdk','flutter','bin','flutter.bat');
const localEnv=path.resolve(projectRoot,'..','TH','.env');
const localH5Sdk=existsSync(localEnv)?parseEnv(readFileSync(localEnv,'utf8')).FATE_H5_FLUTTER_BIN:undefined;
const binary=process.env.FATE_H5_FLUTTER_BIN||localH5Sdk||process.env.FATE_FLUTTER_BIN||(process.platform==='win32'&&existsSync(cached)?cached:'flutter');
// Use the SDK's Dart analyzer so Unicode repository paths keep working.
export function flutter(args){return new Promise((resolve,reject)=>{const tool=args[0]==='analyze'?path.join(path.dirname(binary),process.platform==='win32'?'dart.bat':'dart'):binary;const quote=value=>`'${String(value).replaceAll("'","''")}'`;const command=`& ${quote(tool)} ${args.map(quote).join(' ')}; exit $LASTEXITCODE`;const child=process.platform==='win32'?spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',command],{cwd:flutterRoot,stdio:'inherit',windowsHide:true}):spawn(tool,args,{cwd:flutterRoot,stdio:'inherit'});child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(`SDK tool exited with ${code}`)));});}
export const basePath=process.env.FATE_H5_BASE_PATH||'/thai-landing/';
if(!/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(basePath))throw Error('FATE_H5_BASE_PATH must be an absolute directory path');
async function moveBuild(source,target){
  for(let attempt=0;;attempt++){
    try{return await rename(source,target);}catch(error){
      if(process.platform!=='win32'||!['EPERM','EBUSY','EACCES'].includes(error.code)||attempt===9)throw error;
      // A preview stream or antivirus scan can briefly hold a Windows file handle.
      await pause(200);
    }
  }
}
export async function pruneSiteBackups(temporary=path.join(projectRoot,'tmp')){
  const root=path.resolve(temporary);
  let entries;
  try{
    if(path.relative(root,await realpath(root)))throw Error('Website backup directory must not be a link');
    entries=await readdir(root,{withFileTypes:true});
  }catch(error){if(error.code==='ENOENT')return 0;throw error;}
  const backups=[];
  for(const entry of entries){
    if(!entry.isDirectory()||entry.isSymbolicLink()||!entry.name.startsWith('site-previous-'))continue;
    const directory=path.resolve(root,entry.name);
    if(path.dirname(directory)!==root)throw Error('Unexpected website backup path');
    try{
      const info=await lstat(directory);
      const index=await lstat(path.join(directory,'index.html'));
      if(info.isDirectory()&&!info.isSymbolicLink()&&index.isFile())backups.push({directory,modified:info.mtimeMs});
    }catch(error){if(error.code!=='ENOENT')throw error;}
  }
  backups.sort((a,b)=>b.modified-a.modified||b.directory.localeCompare(a.directory));
  // Only completed website backups are eligible, after a successful publication.
  const expired=backups.slice(3);
  for(const backup of expired)await rm(backup.directory,{recursive:true,force:true,maxRetries:3});
  return expired.length;
}
export async function buildLanding({release=false,noPub=false}={}){
  await import('./prepare-flutter.mjs');
  await viteBuild({configFile:path.join(projectRoot,'vite.h5.config.ts'),logLevel:'warn'});
  const shellPath=path.join(projectRoot,'tmp','h5-shell','h5-shell.js');
  const shellSource=await readFile(shellPath,'utf8');
  const shellMinified=await transformJavaScript(shellSource,{loader:'js',format:'esm',target:'es2020',minify:true,legalComments:'eof'});
  await writeFile(shellPath,shellMinified.code);
  const temporary=path.resolve(projectRoot,'tmp'),destination=path.resolve(projectRoot,'site');
  await mkdir(temporary,{recursive:true});
  const generated=await mkdtemp(path.join(temporary,'react-site-'));
  const previous=path.join(temporary,`site-previous-${Date.now()}`);
  if(!generated.startsWith(temporary+path.sep)||!previous.startsWith(temporary+path.sep)||destination!==path.join(projectRoot,'site'))throw Error('Unexpected build directory');
  // Build the deployable H5 directly from the React entry and static assets.
  // Flutter remains available for the native client, but is not part of this
  // website's build graph or runtime payload.
  await cp(path.join(flutterRoot,'web'),generated,{recursive:true});
  await mkdir(path.join(generated,'assets'),{recursive:true});
  await cp(path.join(flutterRoot,'assets'),path.join(generated,'assets','assets'),{recursive:true});
  await rm(path.join(generated,'runtime'),{recursive:true,force:true});
  await cp(path.join(projectRoot,'tmp','react-runtime'),path.join(generated,'runtime'),{recursive:true});
  const buttons=JSON.parse(await readFile(path.join(projectRoot,'..','TH','backend','content','astrology-buttons.json'),'utf8'));
  const buttonPages=Object.fromEntries(buttons.map(({id,page})=>[id,page]));
  const browserSource=`window.fateAstrologyButtons=${JSON.stringify(buttonPages)};\n`+await readFile(path.join(flutterRoot,'web','browser.js'),'utf8');
  await writeFile(path.join(generated,'browser.js'),browserSource);
  const indexPath=path.join(generated,'index.html');
  let index=await readFile(indexPath,'utf8');
  index=index.replace('$FLUTTER_BASE_HREF',basePath)
    .replace('<script>{{flutter_bootstrap_js}}</script>','<script>window.fateBoot.landingReady()</script>');
  const reactShell='<link rel="stylesheet" href="h5-shell.css"><script type="module" src="h5-shell.js"></script>';
  if(!index.includes('<!-- FATE_REACT_SHELL -->'))throw Error('Missing React H5 shell slot');
  index=index.replace('<!-- FATE_REACT_SHELL -->',reactShell);
  for(const file of await readdir(path.join(projectRoot,'tmp','h5-shell'))){
    const source=path.join(projectRoot,'tmp','h5-shell',file);
    if((await stat(source)).isFile())await cp(source,path.join(generated,file));
  }
  const runtimeSlot='<!-- FATE_WASM_RUNTIME_PRELOAD -->';
  if(!index.includes(runtimeSlot))throw Error('Missing retired runtime preload slot');
  index=index.replace(runtimeSlot,'').replace('<!-- FATE_FONT_PRELOADS -->','');
  if(!index.includes('<script src="browser.js"></script>'))throw Error('Missing browser bootstrap slot');
  index=index.replace('<script src="browser.js"></script>',()=>`<script>${browserSource.replaceAll('</script>','<\\/script>')}</script>`);
  // Inline the form labels and critical styles into the first React response.
  const copies = {};
  const formKeys = 'title language portrait formTitle formCaption date dateParts calendar time unknown city citySearch topics topicLabel disclaimer submitConsent regionPending regionRetry noticeOutdated consentError openLatest'.split(' ');
  for (const file of await readdir(path.join(flutterRoot,'assets','copy'))) {
    if (!file.endsWith('.json')) continue;
    const lang = path.basename(file,'.json');
    const data = JSON.parse(await readFile(path.join(flutterRoot,'assets','copy',file),'utf8'));
    const pick = (object, keys) => Object.fromEntries(keys.map(key => [key,object[key]]));
    const jy = data.jy[lang];
    copies[lang] = {
      jy: pick(jy,formKeys),
      ui: pick(data.ui[lang],['invalidDate','timeRequired','invalidPlace','network','badResult','noCity','morePlaces','confirm','close']),
      marriage: pick(data.marriage[lang],['title','form_hint']),
      generation: pick(data.generation[lang],['storage','busy','retry','previewTitle','preview','reconnecting','waiting','ready','previewFailed','queryError','back']),
      preparing: data.jy[lang].interpretation.steps.basics.status,
      shell: {
        title: jy.interpretation.title,
        basics: jy.interpretation.steps.basics.title,
        placements: jy.interpretation.steps.placements.title,
        reading: jy.interpretation.steps.reading.title,
        complete: jy.interpretation.complete,
        preparing: jy.interpretation.awaitingContent,
        calculating: jy.interpretation.preparing,
        writing: jy.interpretation.steps.reading.status,
        validating: jy.interpretation.validating,
        birthDate: jy.date
      },
      themes: Object.values(data.jyThemes).map(items => items.map(item => item[lang]))
    };
  }
  const formStyle = await readFile(path.join(flutterRoot,'web','birth-form.css'),'utf8');
  index=index.replace('<!-- FATE_BIRTH_COPY -->',()=>`<script>window.fateBirthCopies=${JSON.stringify(copies).replaceAll('<','\\u003c')}</script>`)
    .replace('<link rel="stylesheet" href="birth-form.css">',()=>`<style>${formStyle}</style>`);
  const noScriptPixel = '<noscript><img src="/api/landing/pixel/page-view" width="1" height="1" alt="" style="display:none" referrerpolicy="no-referrer"></noscript>';
  await writeFile(indexPath,index.replace('<!-- FATE_LANDING_PIXEL -->',noScriptPixel));
  // Landing, report, privacy and support are all React routes.
  await writeFile(path.join(generated,'report.html'),index);
  for (const page of ['privacy.html','support.html']) {
    await writeFile(path.join(generated,page),index);
  }
  for(const file of ['flutter_bootstrap.js','birth-form.js','birth-form.css'])await rm(path.join(generated,file),{force:true});
  for(const file of ['h5-shell.js','h5-shell.css','browser.js','runtime/report-pdf.js','fonts/pdf/NotoSansThai-Regular.ttf','fonts/pdf/NotoSansSC-Regular.ttf','fonts/pdf/NotoSansSC-Bold.ttf','fonts/pdf/NotoSansThai-Bold.ttf','fonts/pdf/NotoSansMyanmar-Regular.ttf','fonts/pdf/NotoSansKhmer-Regular.ttf','fonts/pdf/NotoSansLao-Regular.ttf','media/report-loading-inline.mp4'])await stat(path.join(generated,file));
  const compressible=new Set(['.html','.js','.mjs','.css','.json','.svg','.wasm','.ttf','.otf']);
  for(const relative of await readdir(generated,{recursive:true})){
    if(!compressible.has(path.extname(relative)))continue;
    const file=path.join(generated,relative),info=await stat(file);
    if(!info.isFile()||info.size<1024)continue;
    const original=await readFile(file);
    await writeFile(file+'.gz',gzipSync(original,{level:9}));
    const quality=release?11:6;
    const brotli=brotliCompressSync(original,{params:{[constants.BROTLI_PARAM_QUALITY]:quality}});
    if(!brotliDecompressSync(brotli).equals(original))throw Error(`Brotli verification failed: ${relative}`);
    if(brotli.length<original.length)await writeFile(file+'.br',brotli);
  }
  if(release)await new Promise((resolve,reject)=>{
    const python=process.env.FATE_PYTHON_BIN||(process.platform==='win32'?'python':'python3');
    const child=spawn(python,[path.join(projectRoot,'scripts','precompress.py'),generated],{cwd:projectRoot,stdio:'inherit',windowsHide:true});
    child.on('error',reject);child.on('exit',code=>code===0?resolve():reject(Error(`Release compression exited with ${code}`)));
  });
  const hadPrevious=existsSync(destination);
  if(hadPrevious)await moveBuild(destination,previous);
  try{await moveBuild(generated,destination);}catch(error){if(hadPrevious)await moveBuild(previous,destination);throw error;}
  try{await pruneSiteBackups(temporary);}catch(error){console.warn(`Website backup cleanup failed: ${error.message}`);}
  console.log(`React H5 build ready: ${destination}`);
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 try{const args=process.argv.slice(2);if(args.length===1&&args[0]==='release')await buildLanding({release:true});else if(args.length)await flutter(args);else await buildLanding();}catch(error){console.error(error.message);process.exitCode=1;}
}
