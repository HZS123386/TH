import { useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, CalendarDays, ChartNoAxesCombined, ChevronLeft, ChevronRight, Filter as FilterIcon, Globe2, KeyRound, MousePointerClick, Timer } from 'lucide-react';
import { beijingToday, browsers, defaults, move, periods, query, type Dashboard, type Dimension, type Filter, type Host, type Period } from './metrics';
import { Overview } from './Overview';
import { Events, Pages, Sources, Visits } from './Reports';
import './Monitor.css';

const tabs=[['数据概览',ChartNoAxesCombined],['投放与来源',Globe2],['页面停留',Timer],['事件埋点',MousePointerClick],['访问明细',Activity]] as const;
const channels={all:'全部流量',ad:'全部投放',facebook:'Facebook 投放',instagram:'Instagram 投放',other_ad:'其他投放',unattributed:'未完整归因'};
const statusKey='pay59-monitor-filters-v1';

function Filters({value,change}:{value:Filter;change:(v:Filter)=>void}){
  const [expanded,setExpanded]=useState(false);
  const today=beijingToday();
  const filtered=value.source!=='all'||value.device!=='all'||value.browser!=='all'||!!value.utm_source||!!value.utm_campaign||!!value.region||!value.exclude_test;
  function adjust(n:number) {
    const next=move(value.anchor,value.period,n);
    return n===1&&value.period==='week'&&next>today&&move(value.anchor,'day',7-(new Date(value.anchor).getUTCDay()+6)%7)<=today?today:next;
  }
  function apply(e:FormEvent<HTMLFormElement>){
    e.preventDefault();
    const fields=new FormData(e.currentTarget);
    const get=(s:string)=>String(fields.get(s)||'').trim();
    change({...value,source:get('source'),device:get('device'),browser:get('browser'),utm_source:get('utm_source'),utm_campaign:get('utm_campaign'),
      region:get('region').toUpperCase(),exclude_test:fields.has('exclude_test')});
    setExpanded(false);
  }
  function setPeriod(period:Period) {
    change({...value,period,grain:period==='day'?'hour':period==='year'?'month':'day'});
  }
  return <div className="panel p-3">
    <div className="bar justify-between">
      <div className="bar">
        <div className="inline-flex rounded-lg bg-slate-100 p-1">
          {(Object.keys(periods) as Period[]).map(p=><button key={p} className="switch" aria-pressed={value.period===p} onClick={()=>setPeriod(p)}>{periods[p]}</button>)}
        </div>
        {value.period==='custom'?<div className="bar">
          <input aria-label="开始日期" type="date" value={value.start_date} max={value.end_date} onChange={e=>e.target.value&&change({...value,start_date:e.target.value})}/>
          <span>至</span>
          <input aria-label="结束日期" type="date" value={value.end_date} min={value.start_date} max={today} onChange={e=>e.target.value&&change({...value,end_date:e.target.value})}/>
        </div>:<div className="bar">
          <button className="action" aria-label="上一周期" onClick={()=>change({...value,anchor:adjust(-1)})}><ChevronLeft size={16}/></button>
          <input type="date" aria-label="周期内日期" min="2000-01-01" max={today} value={value.anchor} onChange={e=>e.target.value&&e.target.value<=today&&change({...value,anchor:e.target.value})}/>
          <button className="action" aria-label="下一周期" disabled={adjust(1)>today} onClick={()=>change({...value,anchor:adjust(1)})}><ChevronRight size={16}/></button>
          {value.anchor!==today&&<button className="textlink" onClick={()=>change({...value,anchor:today})}>回到本{periods[value.period]}</button>}
        </div>}
      </div>
      <div className="bar">
        {filtered&&<button className="textlink" onClick={()=>{setExpanded(false);change({...defaults(),period:value.period,anchor:value.anchor,grain:value.grain,start_date:value.start_date,end_date:value.end_date})}}>清除条件</button>}
        <button className="action" onClick={()=>setExpanded(!expanded)} aria-expanded={expanded}><FilterIcon size={14}/>筛选来源与设备</button>
      </div>
    </div>
    {expanded&&<form key={JSON.stringify(value)} onSubmit={apply} className="bar mt-3 items-end border-t border-slate-100 pt-3">
      <label className="label">流量范围<select name="source" defaultValue={value.source}>
        {Object.entries(channels).map(([v,n])=><option key={v} value={v}>{n}</option>)}</select></label>
      <label className="label">设备<select name="device" defaultValue={value.device}><option value="all">全部设备</option>
        <option value="mobile">移动端</option><option value="desktop">电脑</option><option value="unknown">未识别</option></select></label>
      <label className="label">进站浏览器<select name="browser" defaultValue={value.browser}><option value="all">全部浏览器</option>
        {Object.entries(browsers).map(([key,name])=><option key={key} value={key}>{name}</option>)}</select></label>
      <label className="label">指定来源<input className="w-36" name="utm_source" maxLength={64} placeholder="utm_source" defaultValue={value.utm_source}/></label>
      <label className="label">活动名称<input name="utm_campaign" maxLength={64} placeholder="utm_campaign" defaultValue={value.utm_campaign}/></label>
      <label className="label">投放地区<input className="w-20" name="region" maxLength={2} pattern="[A-Za-z]{2}" placeholder="TH" defaultValue={value.region}/></label>
      <label className="flex items-center gap-1.5 py-2"><input type="checkbox" name="exclude_test" defaultChecked={value.exclude_test}/>排除测试</label>
      <button className="action primary">应用筛选</button>
    </form>}
    {filtered&&<p className="mt-2 break-all text-xs text-indigo-700">{[channels[value.source as keyof typeof channels],browsers[value.browser],value.utm_source,value.utm_campaign,value.region,
      ({mobile:'移动端',desktop:'电脑',unknown:'未识别'} as Record<string,string>)[value.device],!value.exclude_test&&'含测试流量'].filter(Boolean).join('　/　')}</p>}
  </div>;
}

function Password({host,close}:{host:Host;close:()=>void}){
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function submit(e:FormEvent<HTMLFormElement>){
    e.preventDefault();const form=new FormData(e.currentTarget);
    const current=form.get('current'),replacement=form.get('replacement');
    if(replacement!==form.get('confirm')){setError('两次新密码输入不一致。');return}
    setBusy(true);
    try{
      await host.api('/monitor/password',{method:'POST',body:{current,replacement}});
      host.showLogin();
    }catch(err){setBusy(false);setError((err as Error).message)}
  }
  return <form onSubmit={submit} className="panel grid gap-3 p-4">
    <div><h2>修改独立管理员密码</h2><small>保存后所有该账号的会话将退出，请使用新密码登录。</small></div>
    <div className="bar">
      <input type="password" required maxLength={256} name="current" aria-label="当前密码" placeholder="当前密码" autoComplete="current-password"/>
      <input type="password" required minLength={12} maxLength={128} name="replacement" aria-label="新密码" placeholder="新密码，至少 12 位" autoComplete="new-password"/>
      <input type="password" required minLength={12} maxLength={128} name="confirm" aria-label="确认新密码" placeholder="再次输入新密码" autoComplete="new-password"/>
      <button className="action primary" disabled={busy}>保存并退出</button>
      <button type="button" className="action" onClick={close}>取消</button>
    </div>
    {error&&<span role="alert" className="text-red-700">{error}</span>}
  </form>;
}

function Monitor({host}:{host:Host}) {
  const [restored]=useState(()=>{
    try{return JSON.parse(sessionStorage.getItem(statusKey)||'null') as {filter:Filter;tab:number;dimension:Dimension}|null}
    catch{return null}
  });
  const [filter,setFilter]=useState<Filter>(()=>({...defaults(),...restored?.filter}));
  const [tab,setTab]=useState(restored?.tab??0);
  const [dimension,setDimension]=useState<Dimension>(restored?.dimension??'campaign');
  const [page,setPage]=useState(1),[refresh,setRefresh]=useState(0);
  const [editing,setEditing]=useState(false);
  const [data,setData]=useState<Dashboard>();
  const [error,setError]=useState(''),[busy,setBusy]=useState(true);
  const {monitor,journey}=query(filter,dimension,page);
  const change=(next:Filter)=>{
    if(next.period==='custom'&&next.start_date!==next.end_date&&next.grain==='hour') next={...next,grain:'day'};
    setFilter(next);setPage(1);
  };
  const reload=()=>setRefresh(n=>n+1);
  useEffect(()=>{
    try{sessionStorage.setItem(statusKey,JSON.stringify({filter,tab,dimension}))}catch{/* Optional navigation state. */}
  },[filter,tab,dimension]);
  useEffect(()=>{
    let ignore=false;
    setBusy(true);setError('');
    const run=()=>{
      if(filter.period==='custom'&&(filter.start_date>filter.end_date||Date.parse(filter.end_date)-Date.parse(filter.start_date)>=366*86400000)){
        setError('请选择起止顺序正确且不超过 366 天的日期范围。');setBusy(false);return;
      }
      host.api('/monitor?'+monitor).then(r=>{
        if(ignore)return;
        setData(r as Dashboard);host.updated();
      }).catch((e:Error)=>{if(!ignore)setError(e.message)}).finally(()=>{if(!ignore)setBusy(false)});
    };
    const t=setTimeout(run,80);
    return ()=>{ignore=true;clearTimeout(t)};
  },[host,monitor,refresh,filter.period,filter.start_date,filter.end_date]);
  return <div className="grid min-w-0 grid-cols-1 gap-4 tabular-nums">
    <Filters value={filter} change={change}/>
    <div className="bar justify-between gap-y-0">
      <div className="bar gap-4 border-b border-slate-200">
        {tabs.map(([label,Icon],i)=><button key={label} className="subnav" aria-pressed={tab===i} onClick={()=>setTab(i)}><Icon size={15}/>{label}</button>)}
      </div>
      <button className="bar py-2 text-xs text-slate-500 hover:text-indigo-700" onClick={()=>setEditing(!editing)}><KeyRound size={14}/>修改密码</button>
    </div>
    {editing&&<Password host={host} close={()=>setEditing(false)}/>}
    {error?<div className="panel bar p-5" role="alert">{error}<button className="action" onClick={reload}>重新加载</button>
      <button className="action" onClick={()=>change(defaults())}>重置筛选</button></div>:
      <><div className="bar justify-between text-xs text-slate-500" aria-live="polite">
        <span className="bar"><CalendarDays size={14}/>{busy||!data?'正在更新统计…':data.start+' 至 '+data.end+'　北京时间 · 按访问日期'}</span>
        {filter.exclude_test&&<span>已排除测试标签</span>}
      </div>
      {data&&<div aria-busy={busy} className={busy?'pointer-events-none min-w-0 opacity-50':'min-w-0'}>
        {tab===0&&<Overview data={data} setGrain={grain=>change({...filter,grain})}/>}
        {tab===1&&<Sources {...{data,filter,dimension,host,reload}} select={setDimension}
          focus={(utm_source,utm_campaign)=>{change({...filter,utm_source,utm_campaign});setTab(0)}}/>}
        {tab===2&&<Pages data={data}/>}
        {tab===3&&<Events data={data}/>}
        {tab===4&&<Visits {...{data,host}} jump={setPage} exportQuery={journey}/>}
      </div>}</>}
    <div className="note pb-4">按匿名浏览器去重，缺少可见记录的访问不计入独立访客。访客关闭跟踪或上报中断时，站内数据可能不完整。核实订单按支付服务端回执计算，按到账时间对账请查「订单与支付」。</div>
  </div>;
}

export function mount(element:HTMLElement,host:Host) {
  const shadow=element.attachShadow({mode:'open'});
  const css=document.createElement('link');
  css.rel='stylesheet';css.href='/admin/monitor.css';
  const container=document.createElement('div');
  shadow.append(css,container);
  const root=createRoot(container);
  root.render(<Monitor host={host}/>);
  return ()=>root.unmount();
}
