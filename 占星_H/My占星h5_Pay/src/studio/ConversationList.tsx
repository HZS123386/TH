import {useState} from 'react';
import {Archive, BookOpen, Check, ChevronDown, Clipboard, Compass, Folder, History, MessageCircle, Plus, RefreshCw, Search, SunMedium} from 'lucide-react';
import type {Summary, Thread, Turn} from './client';
import {reportTitle} from './profile';

export function IdBadge({id}:{id:string}){
  const [copied,setCopied]=useState(false);
  const [manual,setManual]=useState(false);
  async function copy(){
    try{await navigator.clipboard.writeText(id);setCopied(true);setTimeout(()=>setCopied(false),2100);}
    catch{setManual(!manual);}
  }
  return <div className="id-badge">
    <button type="button" title={id} aria-label="复制完整会话 ID" onClick={copy}>
      {copied?<Check/>:<Clipboard/>}{copied?'已复制完整 ID':'ID '+id.slice(0,8).toUpperCase()}</button>
    {manual&&<input readOnly value={id} aria-label="完整会话 ID" onFocus={e=>e.target.select()}/>}
  </div>;
}

function stamp(date:string){
  return new Date(date).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',hour12:false});
}

export function ConversationList({items,current,disabled,select,refresh}:{
  items:Summary[]; current:Thread; disabled:boolean; select:(id?:string)=>void; refresh:()=>void;
}){
  const [search,setSearch]=useState('');
  const [archive,setArchive]=useState(false);
  const [expanded,setExpanded]=useState(false);
  const query=search.trim().toLowerCase().replace(/^id\s*/,'');
  const groups=new Map<string,Summary[]>();
  for(const item of items){
    if(!query&&item.archived!==archive)continue;
    if(query&&![item.id,item.title,item.folder,item.birth_date,item.edited_by].some(s=>s.toLowerCase().includes(query)))continue;
    const key=item.folder||'未分组';
    if(!groups.has(key))groups.set(key,[]);
    groups.get(key)!.push(item);
  }
  return <aside className={'threads panel '+(expanded?'expanded':'')} aria-label="团队会话">
    <div className="flex items-center justify-between">
      <button type="button" className="thread-heading" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
        <History/>团队会话 <small>{items.length}</small><ChevronDown className="mobile-expand"/>
      </button>
      <button className="icon" type="button" onClick={refresh} disabled={disabled} aria-label="刷新会话列表"><RefreshCw/></button>
    </div>
    <button className="primary new-thread" disabled={disabled} type="button" onClick={()=>{setExpanded(false);select();}}><Plus/>新建会话</button>
    <div className="thread-body">
      <div className="search-box"><Search/><input value={search} onChange={e=>setSearch(e.target.value)} type="search"
        placeholder="姓名、分组、日期或 ID" aria-label="搜索团队会话"/></div>
      {!query?<div className="thread-tabs">
        <button aria-pressed={!archive} onClick={()=>setArchive(false)}>最近会话</button>
        <button aria-pressed={archive} onClick={()=>setArchive(true)}><Archive/>已归档</button>
      </div>:<div className="pt-3 text-xs muted">搜索范围包含已归档会话</div>}
      <div className="thread-scroll">
        {!groups.size&&<p className="muted py-6 text-center">{query?'没有符合条件的会话':archive?'暂无归档':'保存后可在这里继续咨询'}</p>}
        {[...groups].map(([folder,rows])=><details key={folder} open>
          <summary><Folder/>{folder}<span>{rows.length}</span></summary>
          {rows.map(row=><button key={row.id} type="button" className="thread-item" aria-current={row.id===current.id?'true':undefined}
            disabled={disabled} onClick={()=>{setExpanded(false);select(row.id);}} title={row.id}>
            <strong>{row.title||row.birth_date||'未命名咨询'}</strong>
            <span>{row.archived?'已归档 · ':''}{row.id.slice(0,8).toUpperCase()} · {row.total} 份</span>
            <span>{row.edited_by} · {stamp(row.updated_at)}</span>
          </button>)}
        </details>)}
      </div>
    </div>
  </aside>;
}

export function TurnList({entries,choose,selected}:{entries:Turn[];choose:(entry:Turn,follow:boolean)=>void;selected?:string}){
  const [query,setQuery]=useState('');
  const hits=entries.filter(t=>[t.subject.question,t.subject.window,t.reading.intro.zh,t.reading.intro.th,
    reportTitle(t.subject.mode,t.subject.window,'zh'),reportTitle(t.subject.mode,t.subject.window,'th'),t.subject.mode==='guidance'?'吉凶宜忌 禁忌':'']
    .some(v=>v.toLowerCase().includes(query.trim().toLowerCase())));
  return <section className="panel turn-list" aria-label="历史问答和报告">
    <div className="flex items-center justify-between"><h2><History/>会话记录</h2><small>共 {entries.length} 份</small></div>
    {entries.length>3&&<input type="search" placeholder="搜索问题、年份或答案" aria-label="搜索本会话记录" value={query} onChange={e=>setQuery(e.target.value)}/>}
    {!hits.length&&<p className="muted mt-3">{entries.length?'没有找到相关记录':'生成后，问题和中泰双语报告将保存在本会话。'}</p>}
    {hits.map(t=>{
      const s=t.subject;
      const Icon=s.mode==='daily'?SunMedium:s.mode==='year'?BookOpen:s.mode==='guidance'?Compass:MessageCircle;
      return <article key={t.id} className="turn" data-selected={selected===t.id}>
        <div className="flex gap-2 items-center"><Icon/><strong>{reportTitle(s.mode,s.window,'zh')}</strong><time>{stamp(t.created_at)}</time></div>
        {s.question&&<p className="ask">{s.question}</p>}
        <p className="answer">{t.reading.intro.zh}</p><p lang="th" className="answer">{t.reading.intro.th}</p>
        <div className="flex justify-end gap-3">
          <button type="button" className="text-btn" onClick={()=>choose(t,false)}>查看报告</button>
          <button type="button" className="text-btn" onClick={()=>choose(t,true)}><MessageCircle/>接着问</button>
        </div>
      </article>;
    })}
  </section>;
}
