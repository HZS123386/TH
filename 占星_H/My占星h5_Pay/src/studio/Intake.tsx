import {useEffect, useRef, useState} from 'react';
import {FileText, ImagePlus, LoaderCircle, ScanText, WandSparkles, X} from 'lucide-react';
import {strFromU8, unzipSync} from 'fflate';
import type {Extracted, User} from './client';
import {recognize, StudioError} from './client';

type Attachment={name:string; image?:string;text?:string};
async function readFile(file:File):Promise<Attachment>{
  const name=file.name;
  if(file.size>15*1024*1024)throw Error('单个文件请控制在 15 MB 内。');
  if(/\.(txt|md)$/i.test(name))return {name,text:await file.text()};
  if(/\.docx$/i.test(name)){
    const files=unzipSync(new Uint8Array(await file.arrayBuffer()),{filter:e=>e.name==='word/document.xml'&&e.originalSize<3_000_000});
    const contents=files['word/document.xml'];
    if(!contents)throw Error('无法读取 Word 正文，请改用截图或粘贴文字。');
    const doc=new DOMParser().parseFromString(strFromU8(contents),'application/xml');
    return {name,text:Array.from(doc.getElementsByTagNameNS('*','p'),p=>p.textContent).join('\n')};
  }
  if(!/^image\/(jpeg|webp|png)$/i.test(file.type))throw Error('请使用 JPG、PNG、WebP、TXT、MD 或 DOCX 文件。');
  const url=URL.createObjectURL(file);
  try{
    const img=new Image();img.src=url;await img.decode();
    const canvas=document.createElement('canvas');
    let scale=Math.min(1,2400/Math.max(img.naturalWidth,img.naturalHeight));
    for(let n=0;n<5;n++){
      canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));
      canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
      const ctx=canvas.getContext('2d');
      if(!ctx)break;
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(img,0,0,canvas.width,canvas.height);
      const image=canvas.toDataURL('image/jpeg',0.9);
      if(image.startsWith('data:image/jpeg;')&&image.length<1_950_000)return {name,image};
      scale*=0.76;
    }
    throw Error('图片过大，请裁剪后再上传。');
  }finally{URL.revokeObjectURL(url);}
}

export function Intake({user,identify,working,setWorking,leave}:{
  user:User;identify:(text:string,parsed?:Extracted)=>Promise<void>;working:boolean;
  setWorking:(v:boolean)=>void;leave:(msg:string)=>void;
}){
  const [raw,setRaw]=useState('');
  const [files,setFiles]=useState<Attachment[]>([]);
  const [problem,setProblem]=useState('');
  const [drag,setDrag]=useState(false);
  const picker=useRef<HTMLInputElement>(null);
  const control=useRef<AbortController|null>(null);
  useEffect(()=>()=>control.current?.abort(),[]);
  async function add(list:FileList){
    const selected=Array.from(list);
    if(!selected.length||working)return;
    if(files.length+selected.length>4){setProblem('每次最多识别 4 个文件，请分批添加。');return;}
    setWorking(true);setProblem('');
    try{
      const added:Attachment[]=[];
      for(const file of selected)added.push(await readFile(file));
      setFiles(prev=>[...prev,...added]);
    }catch(err){setProblem(err instanceof Error?err.message:'文件无法读取，请换一张截图。');}
    finally{setWorking(false);}
  }
  async function parse(useVision:boolean){
    if(working)return;
    setWorking(true);setProblem('');
    const ctrl=new AbortController();control.current=ctrl;
    const timer=setTimeout(()=>ctrl.abort(),110000);
    try{
      const text=[raw.trim(),...files.map(f=>f.text)].filter(Boolean).join('\n');
      const images=files.flatMap(f=>f.image?[f.image]:[]);
      if(!text&&!images.length)throw Error('请先添加资料。');
      if(text.length>12000)throw Error('文字超过 12,000 字，请分批识别。');
      const data=useVision?await recognize(user,text,images,ctrl.signal):undefined;
      if(data&&!data.birth_date&&!data.history&&!data.question&&!data.mode)throw Error('没有识别到有效咨询内容，请裁剪截图或手动填写。');
      await identify(text,data);
      setFiles([]);setRaw('');
    }catch(err){
      if(err instanceof StudioError&&[401,403].includes(err.status))leave(err.message);
      else setProblem(ctrl.signal.aborted?'本次识别超时，请稍后重试。':err instanceof Error?err.message:'无法识别，请手动填写。');
    }finally{clearTimeout(timer);setWorking(false);control.current=null;}
  }
  return <div onDragOver={e=>{e.preventDefault();setDrag(true);}} onDragLeave={()=>setDrag(false)}
    onDrop={e=>{e.preventDefault();setDrag(false);if(!picker.current?.matches(':disabled'))void add(e.dataTransfer.files);}}>
    <div className="flex justify-between items-center gap-2 mb-3">
      <h2><ScanText/>咨询资料</h2>
      <button className="text-btn" type="button" onClick={()=>picker.current?.click()} disabled={working}><ImagePlus/>添加附件</button>
      <input ref={picker} hidden type="file" multiple accept="image/jpeg,image/png,image/webp,.txt,.md,.docx" aria-label="选择咨询附件"
        onChange={e=>{if(e.target.files)void add(e.target.files);e.target.value='';}}/>
    </div>
    <textarea className={'raw '+(drag?'dragging':'')} aria-label="用户原消息" maxLength={12000} value={raw} disabled={working}
      onPaste={e=>{if(e.clipboardData.files.length){e.preventDefault();void add(e.clipboardData.files);}}}
      onChange={e=>{setRaw(e.target.value);setProblem('');}}
      placeholder={'粘贴客户留言或聊天截图，也可拖放图片、Word 和文本。\n例如 12 กันยายน 2539 เชียงใหม่  生成吉凶宜忌报告'}/>
    {!!files.length&&<div className="attachment-grid">{files.map((f,i)=><div key={i} className="attachment">
      {f.image?<img src={f.image} alt={f.name}/>:<FileText/>}<span>{f.name}</span>
      <button type="button" aria-label={'移除 '+f.name} onClick={()=>{setFiles(files.filter((_,n)=>n!==i));setProblem('');}}><X/></button>
    </div>)}</div>}
    <div className="intake-actions">
      <button type="button" className="secondary" onClick={()=>parse(false)} disabled={working||!raw.trim()||!!files.length}>
        <WandSparkles/>识别资料</button>
      <button type="button" className="text-btn" onClick={()=>parse(true)} disabled={working||(!raw.trim()&&!files.length)}>
        {working?<LoaderCircle className="animate-spin"/>:<ScanText/>}{working?'识别中…':'识别聊天记录'}</button>
    </div>
    <p className="fine">聊天记录交由 GPT 识别。原图不存档，请先遮盖电话、账号等无关信息。最多 4 份附件。</p>
    {problem&&<p role="alert" className="mt-2">{problem}</p>}
  </div>;
}
