import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import {
  Archive, ArchiveRestore, ArrowRight, BookOpen, CalendarDays, Check, ChevronDown, CloudCheck, Copy, Download, Eye, EyeOff, FileText,
  Compass, Globe2, KeyRound, LoaderCircle, LogOut, MessageCircle, MoonStar, RotateCcw, Sparkles, SunMedium, UserRound, X,
} from 'lucide-react';
import {getCity, getRegionPath, loadRegions, searchCities} from '../regions';
import { login, logout, session, generate, StudioError } from './client';
import type {Extracted,Notes,User,Turn} from './client';
import { exactCity,profileLabel,reportTitle,todayIn } from './profile';
import type {Profile, Locale} from './profile';
import {useConversations,threadName} from './useConversations';
import {asReport,matchReading,readIntake,repeatNotice,requestWindow} from './consultation';
import {ConversationList,IdBadge,TurnList} from './ConversationList';
import {Intake} from './Intake';
import { downloadWord, replyText, reportBlocks } from './word';
import type { Draft } from './word';
import { Orbital } from './Orbital';

const modes = [
  { id:'daily', name:'今日运势', icon:SunMedium },
  { id:'year', name:'年度运势', icon:BookOpen },
  { id:'guidance', name:'吉凶宜忌', icon:Compass },
  { id:'question', name:'问题解答', icon:MessageCircle },
] as const;
function Brand() {
  return <div className="brand flex items-center gap-3"><span className="brand-icon"><MoonStar size={21}/></span>LUNAMU</div>;
}
function Login({enter, initial}:{enter:(u:User)=>void;initial:string}) {
  const [show,setShow]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState(initial);
  async function submit(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form=new FormData(e.currentTarget);
    setBusy(true); setError('');
    try {enter(await login(String(form.get('name')).trim(),String(form.get('pass'))));}
    catch(err){setError(err instanceof StudioError?err.message:'连接失败，请检查网络后重试');}
    finally {setBusy(false);}
  }
  return <main className="entry">
    <section className="intro">
      <Brand/><div className="orbits"><Orbital/></div>
      <div className="intro-text"><div className="eyebrow">LUNAMU STUDIO</div><h1>星象咨询工作台</h1>
        <p>从一条留言，到一份写给对方的解读。</p></div>
    </section>
    <div className="sign-in">
      <form onSubmit={submit} className="grid gap-5">
        <div><div className="eyebrow">STAFF ACCESS</div><h2>客服登录</h2><p className="muted">使用客服或管理员账号登录</p></div>
        <label>账号<span className="input-icon"><UserRound size={18}/><input required name="name" autoComplete="username" placeholder="输入账号"/></span></label>
        <label>密码<span className="input-icon"><KeyRound size={18}/><input required name="pass" autoComplete="current-password" type={show?'text':'password'} placeholder="输入密码"/>
          <button type="button" className="icon" aria-label={show?'隐藏密码':'显示密码'} onClick={()=>setShow(!show)}>{show?<EyeOff size={18}/>:<Eye size={18}/>}</button>
        </span></label>
        {error && <p role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy?<LoaderCircle className="animate-spin" size={18}/>:null}进入工作台<ArrowRight size={18}/></button>
      </form>
    </div>
  </main>;
}

function Preview({draft,busy,stop}:{draft:Draft|null;busy:boolean;stop:()=>void}) {
  const [lang,setLang]=useState<Locale>('th');
  const [copied,setCopied]=useState('');
  const [exportError,setExportError]=useState(false);
  useEffect(()=>{setCopied('');setExportError(false);},[lang,draft]);
  useEffect(()=>{if(!copied)return; const t=setTimeout(()=>setCopied(''),2400);return ()=>clearTimeout(t);},[copied]);
  async function copy() {
    if(!draft)return;
    try {await navigator.clipboard.writeText(replyText(draft.reading,lang));setCopied('已复制');}
    catch {setCopied('请长按选中正文复制');}
  }
  return <section className="preview panel" aria-label="报告预览">
    <div className="preview-head flex items-center justify-between gap-3">
      <h2><FileText/>报告预览</h2>
      <div className="toggle flex">{(['th','zh'] as const).map(key=><button key={key} type="button" aria-pressed={lang===key} onClick={()=>setLang(key)}>{key==='zh'?'中文':'ภาษาไทย'}</button>)}</div>
    </div>
    {busy?<div className="empty" role="status">
      <Orbital small/><h3>正在排盘并撰写双语解读</h3><p>RoxyAPI 提供星盘，GPT 撰写中泰文。较长的报告需要多等一会儿。</p>
      <button type="button" onClick={stop} className="text-btn">停止等待</button>
    </div>: draft ? <>
      <article className="paper" lang={lang==='th'?'th':'zh-CN'}>
        <span className="eyebrow">LUNAMU</span>
        <h3>{reportTitle(draft.mode,draft.window,lang)}</h3>
        <div className="profile">{lang==='th'?'เกิดวันที่ ':'出生日期　'}{profileLabel(draft.profile,lang)}</div>
        <p className="lead">{draft.reading.intro[lang]}</p>
        {reportBlocks(draft.reading,lang).map((block,i)=>{
          if(block.kind==='chapter')return <h4 className="border-t border-violet-100 pt-4" key={i}>{block.title}</h4>;
          if(block.kind==='actions')return <table key={i} className="my-3 w-full table-fixed border-collapse text-left text-sm leading-relaxed">
            <thead className="bg-[#f2ecfc] text-[#523880]"><tr>{block.header.map((heading,j)=>
              <th key={j} scope="col" className="border border-[#e1ddec] p-2 first:w-1/5">{heading}</th>)}</tr></thead>
            <tbody>{block.rows.map(([topic,action,signal])=><tr key={topic} className="align-top text-[#51495e]">
              <th scope="row" className="border border-[#e1ddec] p-2">{topic}</th>
              <td className="border border-[#e1ddec] p-2">{action}</td>
              <td className="border border-[#e1ddec] p-2">{signal}</td>
            </tr>)}</tbody>
          </table>;
          return <section key={i}>
            {draft.mode==='guidance'?<h5 className="mt-4 mb-1 font-semibold text-[#553878]">{block.title}</h5>:<h4>{block.title}</h4>}
            <p>{block.text}</p>
          </section>;
        })}
      </article>
      <div className="actions flex flex-wrap gap-2">
        <button type="button" className="secondary" onClick={copy}>{copied?<Check/>:<Copy/>}{copied||'复制回复'}</button>
        {(['zh','th'] as const).map(l=><button key={l} type="button" className={l===lang?'primary':'secondary'} onClick={()=>{
          try{downloadWord(draft,l);}catch{setExportError(true);}
        }}><Download/>{l==='th'?'泰文':'中文'} Word</button>)}
        {exportError && <p role="alert">文档导出失败，请复制正文保存。</p>}
      </div>
    </>:<div className="empty">
      <Orbital small/><h3>在这里查看双语解读</h3>
      <p>填写出生资料后生成报告。<br/>可切换中泰文预览，复制回复或下载 Word。</p>
    </div>}
  </section>;
}

function Workspace({user,leave}:{user:User;leave:(message:string)=>void}) {
  const chats=useConversations(user,leave);
  const {thread,entries,active}=chats;
  const p=thread.draft;
  const {mode,year,question}=p;
  const profile:Profile={...p,city:getCity(p.city_id)};
  const [ready,setReady]=useState(false);
  const [message,setMessage]=useState('');
  const [error,setError]=useState('');
  const [busy,setBusy]=useState(false);
  const [parsing,setParsing]=useState(false);
  const [placeActive,setPlaceActive]=useState(false);
  const request=useRef<AbortController|null>(null);
  const result=useRef<HTMLDivElement>(null);
  const today=todayIn(profile.zone);
  const thisYear=+today.slice(0,4);
  const reply=entries.find(e=>e.id===p.reply_to);
  const range=requestWindow(p,reply);
  const existing=matchReading(entries,p,range);
  const notice=existing?undefined:repeatNotice(entries,p,range);
  const locked=busy||parsing||chats.loading;
  const [confirmForce,setConfirmForce]=useState(false);
  const [intakeKey,setIntakeKey]=useState(0);
  const cities=placeActive && profile.place.trim() ? searchCities(profile.place).slice(0,6) : [];
  useEffect(()=>{
    void loadRegions(undefined,{includeUS:false}).then(()=>setReady(true)).catch(()=>setMessage('地名库未完全加载，可手动填写并选择时区。'));
    return ()=>request.current?.abort();
  },[]);
  useEffect(()=>{
    const timer=setTimeout(()=>leave('登录已过期，请重新登录'),Math.max(0,user.expires*1000-Date.now()));
    return ()=>clearTimeout(timer);
  },[user.expires,leave]);
  function changed() {setConfirmForce(false);setMessage('');setError('');}
  function update(fields:Partial<Notes>) {
    changed();
    chats.update({draft:{...p,...fields}});
  }
  function updateProfile(fields:Partial<Profile>){
    const {city,...rest}=fields;
    update({...rest,...('city' in fields?{city_id:city?.id||''}:{}),covered:'',reply_to:null});
  }
  async function switchThread(id?:string,reload=false) {
    if(locked)return;
    if(await chats.select(id,reload)){changed();setIntakeKey(k=>k+1);setPlaceActive(false);}
  }
  async function archive(){
    chats.update({archived:!thread.archived});
    if(!thread.archived)await switchThread();
    else await chats.flush().catch(chats.fail);
  }
  async function identify(input:string,detected?:Extracted) {
    if(!ready) await loadRegions(undefined,{includeUS:false}).then(()=>setReady(true)).catch(()=>{});
    const next=readIntake(p,input,detected);
    update(next);
    setMessage([next.date?'已填入出生资料，请核对':'请补充出生日期',next.time?'':'出生时间未知',next.city_id?'':'请核对出生地或时区',
      detected?.history?'过往咨询已写入会话备注':''].filter(Boolean).join('，'));
  }
  function choose(turn:Turn,follow:boolean){
    if(locked)return;
    changed();chats.setActive(turn);
    if(follow){
      const s=turn.subject;
      update({date:s.birth_date,time:s.birth_time||'',city_id:s.city_id,place:s.place,zone:s.zone,
        mode:'question',question:'',reply_to:turn.id,covered:''});
      requestAnimationFrame(()=>document.getElementById('follow-up')?.focus());
    }else result.current?.scrollIntoView({block:'start',behavior:'smooth'});
  }
  async function produce(e:FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if(locked||request.current)return;
    if(!profile.date || profile.date>today){setError('请填写有效的出生日期');return;}
    if(mode==='question'&&!question.trim()){setError('请填写用户的问题');return;}
    if(existing&&!confirmForce){choose(existing,false);setMessage('已调出原报告，本次未调用排盘或写作接口。');return;}
    if(notice&&!confirmForce){setConfirmForce(true);return;}
    if(p.city_id&&!profile.city){setError('城市资料还未加载，请稍后重试或重新选择出生地。');return;}
    setBusy(true);setError('');
    const ctrl=new AbortController();
    request.current=ctrl;
    const timeout=setTimeout(()=>ctrl.abort(),240000);
    if(innerWidth<900)result.current?.scrollIntoView({behavior:'smooth'});
    try{
      const saved=await chats.flush();
      if(request.current!==ctrl)return;
      const turn=await generate(user,saved,range,confirmForce,ctrl.signal);
      if(request.current===ctrl){
        chats.addTurn(turn);setConfirmForce(false);
        setMessage(turn.reused?'已调出本会话的历史报告。':'已保存至当前会话，可继续追问。');
      }
    }catch(err) {
      if(request.current!==ctrl)return;
      if(err instanceof StudioError && [401,403].includes(err.status)){leave(err.message);return;}
      setError(ctrl.signal.aborted?'生成超时，资料已保留，请重试。':err instanceof StudioError?err.message:'暂时无法连接生成服务，请检查网络后重试。');
      if(innerWidth<900)document.getElementById('generate')?.scrollIntoView({block:'center'});
    }finally{clearTimeout(timeout);if(request.current===ctrl){request.current=null;setBusy(false);}}
  }
  function stop(){request.current?.abort();request.current=null;setBusy(false);}
  async function exit() {
    try{await chats.flush();stop();await logout(user);history.replaceState(null,'',location.pathname);leave('');}
    catch(err){if(err instanceof StudioError && err.status===401)leave('');else setError('退出登录失败，请重试。');}
  }
  return <div className="workspace">
    <header className="top"><div className="wrap flex items-center justify-between">
      <div className="flex items-center gap-5"><Brand/><span className="divider hidden sm:block"/> <span className="hidden sm:block text-sm">星象咨询工作台</span></div>
      <div className="flex items-center gap-4"><span className="account"><UserRound/>{user.username}</span><button className="exit" type="button" onClick={exit}><LogOut/>退出</button></div>
    </div></header>
    <main className="wrap studio-layout">
      <ConversationList items={chats.items} current={thread} disabled={locked}
        select={id=>void switchThread(id)} refresh={()=>void chats.refresh()}/>
      <div className="min-w-0">
      <div className="work-title">
        <div className="title-line">
          <input aria-label="会话名称" maxLength={90} value={thread.title} disabled={locked}
            placeholder={threadName(thread)} onChange={e=>chats.update({title:e.target.value})}/>
          <IdBadge key={thread.id} id={thread.id}/>
        </div>
        <div className="thread-tools">
          <input aria-label="会话分组" list="folders" placeholder="输入或选择分组" maxLength={40} disabled={locked}
            value={thread.folder} onChange={e=>chats.update({folder:e.target.value})}/>
          <datalist id="folders">{[...new Set(chats.items.map(t=>t.folder).filter(Boolean))].map(f=><option key={f} value={f}/>)}</datalist>
          <button className="text-btn" disabled={locked||chats.saving||!chats.dirty} onClick={()=>void chats.flush().catch(chats.fail)}>
            <CloudCheck/>{chats.loading?'载入中':chats.saving?'保存中':chats.dirty?'保存会话':thread.revision?'已保存':'自动保存'}</button>
          <button className="secondary" type="button" onClick={archive} disabled={locked||(!thread.revision&&!chats.dirty)}>
            {thread.archived?<ArchiveRestore/>:<Archive/>}{thread.archived?'恢复会话':'归档'}</button>
        </div>
      </div>
      {chats.fault&&<div role="alert" className="mb-4">{chats.fault}
        <button className="text-btn" type="button" disabled={locked} onClick={()=>void switchThread(thread.revision?thread.id:undefined,true)}>
          <RotateCcw/>重新载入</button></div>}
      <div className="columns">
        <form className="panel details" onSubmit={produce}>
          <fieldset disabled={locked}>
            <Intake key={thread.id+intakeKey} user={user} working={parsing} setWorking={setParsing} identify={identify} leave={leave}/>
            {message&&<p className="notice" role="status">{message}</p>}
            <div className="two mt-4">
              <label>出生日期 <small>公历</small><input type="date" required max={today} value={profile.date} onChange={e=>updateProfile({date:e.target.value})}/></label>
              <label>出生时间 <small>不详可空</small><input type="time" value={profile.time} onChange={e=>updateProfile({time:e.target.value})}/></label>
            </div>
            <div className="two mt-4">
              <div className="relative"><label>出生地 <small>选填</small><input type="text" maxLength={100} autoComplete="off" placeholder="搜索城市或府名" value={profile.place}
                onFocus={()=>setPlaceActive(true)} onBlur={()=>setPlaceActive(false)} onChange={e=>{
                  const place=e.target.value,city=exactCity(place);setPlaceActive(true);
                  updateProfile({place,city,zone:city?.zone??profile.zone});
                }}/></label>
                {!!cities.length && <div className="places">{cities.map(city=><button type="button" key={city.id} onMouseDown={e=>e.preventDefault()}
                    onClick={()=>{updateProfile({place:city.name['zh-CN'],city,zone:city.zone});setPlaceActive(false);}}>
                    {city.name['zh-CN']}　{city.name.th}<small>{getRegionPath(city,'zh-CN')}</small></button>)}</div>}
              </div>
              <label>出生地时区<div className="select"><select value={profile.zone} onChange={e=>updateProfile({zone:e.target.value,city:profile.city?.zone===e.target.value?profile.city:undefined})}>
                <option value="Asia/Bangkok">泰国时间 UTC+7</option><option value="Asia/Shanghai">北京时间 UTC+8</option>
                {!['Asia/Bangkok','Asia/Shanghai'].includes(profile.zone)&&<option value={profile.zone}>{profile.zone}</option>}
              </select><ChevronDown/></div></label>
            </div>
            <details className="memory" key={thread.id} open={!!p.notes}>
              <summary><MessageCircle/>会话备注与已发报告 <small>仅当前会话引用</small></summary>
              <textarea aria-label="会话备注" value={p.notes} maxLength={6000} placeholder="记录客户已问过的问题、收到的报告或其他需要记住的情况。"
                onChange={e=>update({notes:e.target.value})}/>
            </details>
            <div className="rule"/>
            <h2><Sparkles/>解读类型</h2>
            <div className="modes grid grid-cols-2 gap-2 my-4">{modes.map(({id,name,icon:Icon})=><button type="button" aria-pressed={mode===id} key={id} onClick={()=>{if(mode!==id)update({mode:id,reply_to:null,covered:''});}}><Icon/>{name}</button>)}</div>
            {range==='natal'? <div className="when"><Compass/>{mode==='guidance'?'本命盘 · 长期解读':'沿用本命盘'}<span>{mode==='guidance'?'吉凶倾向、禁忌与补运化解':'可指定今天或年份'}</span></div>
            :mode==='year'? <label className="year">报告年份<div className="select"><select value={year} onChange={e=>update({year:+e.target.value,covered:''})}>
              {[...new Set([thisYear,thisYear+1,thisYear+2,year])].map(y=><option key={y} value={y}>{y} 年（佛历 {y+543}）{y===thisYear+1?' · 明年':''}</option>)}
            </select><ChevronDown/></div></label>:<div className="when"><CalendarDays/>{range.length===4?range+' 年（佛历 '+(+range+543)+'）':range.replaceAll('-',' / ')} <span>{profile.zone==='Asia/Bangkok'?'泰国时间':profile.zone==='Asia/Shanghai'?'北京时间':profile.zone}</span></div>}
            {reply&&<div className="reply-to"><span>追问 · {reply.subject.question||reportTitle(reply.subject.mode,reply.subject.window,'zh')}</span>
              <button aria-label="取消引用" type="button" onClick={()=>update({reply_to:null})}><X/></button></div>}
            <label className="mt-4 block">用户问题 {mode!=='question'&&<small>选填</small>}
              <textarea id="follow-up" required={mode==='question'} maxLength={1200} value={question} onChange={e=>update({question:e.target.value,covered:''})}
                placeholder={mode==='question'?'粘贴用户的具体问题，支持中文或泰文':mode==='guidance'?'例如，和熟人合作有哪些禁忌？如何化解？':'想重点了解的方向，例如工作、感情或家庭'}/></label>
          </fieldset>
          {(existing||notice)&&!busy&&<div className="duplicate" role="status">
            <strong>{existing?'当前会话已有相同解读':'请核对之前的解读'}</strong>
            <p>{existing?'可以直接查看和下载，无需重新排盘。':notice?.message}</p>
            {notice?.turn&&<button type="button" className="text-btn" onClick={()=>choose(notice.turn!,false)}>{mode==='guidance'?'查看已有的吉凶宜忌报告':'查看同一时段的报告'}</button>}
            {existing&&!confirmForce&&<button type="button" className="text-btn" onClick={()=>setConfirmForce(true)}>仍要生成新版本</button>}
            {confirmForce&&<button type="button" className="text-btn" onClick={()=>setConfirmForce(false)}>取消重新生成</button>}
          </div>}
          {error&&<p role="alert" className="my-2">{error}</p>}
          <button id="generate" type="submit" disabled={locked} className="primary w-full mt-4">
            {busy?<LoaderCircle className="animate-spin"/>:<Sparkles/>}{busy?'正在生成…':confirmForce?'确认生成新版本':existing?'查看已有报告':notice?'仍要生成新版本':mode==='question'?'生成中泰双语回答':'生成中泰双语报告'}
          </button>
          <p className="hint"><Globe2/>客服团队共享已保存的资料和报告。RoxyAPI 排盘，GPT 结合本会话备注和历史解读。</p>
        </form>
        <div className="min-w-0">
          <div className="result" ref={result}><Preview key={active?.id||thread.id} draft={active?asReport(active):null} busy={busy} stop={stop}/></div>
          <TurnList key={thread.id} entries={entries} selected={active?.id} choose={choose}/>
        </div>
      </div>
      </div>
    </main>
  </div>;
}
export function Studio(){
  const [user,setUser]=useState<User|null>();
  const [message,setMessage]=useState('');
  function leave(text:string){setMessage(text);setUser(null);}
  useEffect(()=>{session().then(setUser).catch(err=>leave(err instanceof StudioError&&err.status===401?'':'暂时无法读取登录状态，请尝试登录。'));},[]);
  if(user===undefined)return <main className="grid min-h-screen place-items-center"><LoaderCircle className="animate-spin" aria-label="正在加载"/></main>;
  return user?<Workspace user={user} leave={leave}/>:<Login initial={message} enter={setUser}/>;
}
