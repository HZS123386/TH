import {FormEvent, useEffect, useMemo, useRef, useState} from 'react';
import type {LifeReport, NatalFocus} from '../lib/lifeReport';
import birthCityStarters from './birth-city-starters.json';

type Language='zh'|'th'|'en'|'vi'|'my'|'km'|'lo'|'ms'|'id';
type Place={id:string;countryCode:string;timeZone:string;nameEnglish:string;nameChinese?:string;nameThai?:string;provinceNameEnglish?:string;provinceNameChinese?:string;provinceNameThai?:string};
type CityLookup={country:string;query:string;attempt:number;items?:Place[];failed?:boolean};
type CityGesture={pointer:number;y:number;scroll:number;moved:boolean;item:Place};
type Copy={jy:Record<string,any>;ui:Record<string,string>;marriage:{title:string;form_hint:string};generation:Record<string,string>;themes:string[][]};
type Picker='date'|'time'|null;
const countries:Record<Language,string>={th:'TH',en:'SG',zh:'CN',vi:'VN',my:'MM',km:'KH',lo:'LA',ms:'MY',id:'ID'};
const starterCities:Partial<Record<string,Place[]>>=birthCityStarters;
const noCities:Place[]=[];
const themeArtwork=[
  {src:'assets/assets/images/theme-chart.webp',width:517,height:389},
  {src:'assets/assets/images/theme-couple.webp',width:517,height:443},
];
const languages:{id:Language;label:string}[]=[{id:'th',label:'ภาษาไทย'},{id:'en',label:'English'},{id:'zh',label:'简体中文'},{id:'vi',label:'Tiếng Việt'},{id:'my',label:'မြန်မာ'},{id:'km',label:'ខ្មែរ'},{id:'lo',label:'ລາວ'},{id:'ms',label:'Bahasa Melayu'},{id:'id',label:'Bahasa Indonesia'}];
const noticeVersion='h5-data-use-3';
const focusOptions: NatalFocus[] = ['relationship', 'career', 'wealth', 'general'];
const submissionKey='fate-birth-submission';
const submissionBudgetMs = 17000;

function savedSubmission() {
  try {
    const saved = sessionStorage.getItem(submissionKey);
    if (saved) return JSON.parse(saved);
  } catch {}
  return history.state?.[submissionKey];
}

export function saveSubmission(record:unknown) {
  try {
    if (record) sessionStorage.setItem(submissionKey,JSON.stringify(record));
    else sessionStorage.removeItem(submissionKey);
  } catch {}
  try {
    const state = {...history.state};
    if (record) state[submissionKey] = record;
    else delete state[submissionKey];
    history.replaceState(state,'');
  } catch {}
}

function uuid(){if(crypto.randomUUID)return crypto.randomUUID();const b=crypto.getRandomValues(new Uint8Array(16));b[6]=(b[6]&15)|64;b[8]=(b[8]&63)|128;const h=[...b].map(v=>v.toString(16).padStart(2,'0')).join('');return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`}
function pad(value:number){return String(value).padStart(2,'0')}
function today(zone='Asia/Bangkok'){try{return window.fateH5?.today?.(zone)||new Date().toISOString().slice(0,10)}catch{return new Date().toISOString().slice(0,10)}}
function days(year:number,month:number){return new Date(Date.UTC(year,month,0)).getUTCDate()}

function Wheel({buttonId,label,min,max,value,text,onChange}:{buttonId:string;label:string;min:number;max:number;value:number;text:(value:number)=>string;onChange:(value:number)=>void}){
  const rail=useRef<HTMLDivElement>(null);
  useEffect(()=>{let frame=0;const align=()=>{const row=rail.current?.querySelector<HTMLElement>('.birth-wheel-item');if(!rail.current||!row)return;const height=row.getBoundingClientRect().height;if(!height){frame=requestAnimationFrame(align);return}rail.current.scrollTop=(value-min)*height};align();frame=requestAnimationFrame(align);return()=>cancelAnimationFrame(frame)},[min,value]);
  return <div ref={rail} className="birth-wheel" tabIndex={0} role="spinbutton" aria-label={label} aria-valuemin={min} aria-valuemax={max} aria-valuenow={value} aria-valuetext={text(value)} onScroll={event=>{const row=event.currentTarget.querySelector<HTMLElement>('.birth-wheel-item');if(!row)return;const next=Math.max(min,Math.min(max,min+Math.round(event.currentTarget.scrollTop/row.getBoundingClientRect().height)));if(next!==value)onChange(next)}} onKeyDown={event=>{let next=value;if(event.key==='ArrowUp')next++;else if(event.key==='ArrowDown')next--;else if(event.key==='PageUp')next+=10;else if(event.key==='PageDown')next-=10;else if(event.key==='Home')next=min;else if(event.key==='End')next=max;else return;event.preventDefault();onChange(Math.max(min,Math.min(max,next)))}}><div className="birth-wheel-items" aria-hidden="true">{Array.from({length:max-min+1},(_,index)=>min+index).map(number=><div key={number} className="birth-wheel-item" data-astro-button={buttonId} data-value={number} data-selected={number===value?'':undefined} onClick={()=>onChange(number)}>{text(number)}</div>)}</div></div>
}

function DateTimePicker({kind,copy,date,time,maxDate,onClose,onConfirm}:{kind:Exclude<Picker,null>;copy:Copy;date:string;time:string;maxDate:string;onClose:()=>void;onConfirm:(value:string)=>void}){
  const dialog=useRef<HTMLDialogElement>(null);
  const initial=kind==='date'?(date||'1990-07-15').split('-').map(Number):(time||'07:15').split(':').map(Number);
  const [parts,setParts]=useState(initial);const dateParts=maxDate.split('-').map(Number);const [maxYear,maxMonth,maxDay]=dateParts;
  const set=(index:number,value:number)=>setParts(current=>{const next=[...current];next[index]=value;if(kind==='date'){const monthMax=value===maxYear&&index===0?maxMonth:next[0]===maxYear?maxMonth:12;next[1]=Math.min(next[1],monthMax);const dayMax=next[0]===maxYear&&next[1]===maxMonth?Math.min(days(next[0],next[1]),maxDay):days(next[0],next[1]);next[2]=Math.min(next[2],dayMax)}return next});
  const j=copy.jy;const labels=j.dateParts||{};
  useEffect(()=>{dialog.current?.showModal();return()=>dialog.current?.close()},[]);
  return <dialog ref={dialog} id="birth-picker" aria-labelledby="birth-picker-title" onCancel={event=>{event.preventDefault();onClose()}}><h2 id="birth-picker-title">{kind==='date'?j.date:j.time}</h2><div id="birth-picker-wheels" className="birth-picker-wheels" data-time={kind==='time'?'':undefined}>{kind==='date'?<><Wheel buttonId="birth_wheel_year" label={labels.year} min={1901} max={maxYear} value={parts[0]} text={value=>value+(document.documentElement.lang==='zh'?labels.year:'')} onChange={value=>set(0,value)}/><Wheel buttonId="birth_wheel_month" label={labels.month} min={1} max={parts[0]===maxYear?maxMonth:12} value={parts[1]} text={value=>document.documentElement.lang==='zh'?value+labels.month:new Intl.DateTimeFormat(document.documentElement.lang,{month:'short',timeZone:'UTC'}).format(new Date(Date.UTC(2000,value-1,1)))} onChange={value=>set(1,value)}/><Wheel buttonId="birth_wheel_day" label={labels.day} min={1} max={parts[0]===maxYear&&parts[1]===maxMonth?Math.min(days(parts[0],parts[1]),maxDay):days(parts[0],parts[1])} value={parts[2]} text={value=>value+(document.documentElement.lang==='zh'?labels.day:'')} onChange={value=>set(2,value)}/></>:<><Wheel buttonId="birth_wheel_hour" label={document.documentElement.lang==='zh'?'小时':'hour'} min={0} max={23} value={parts[0]} text={pad} onChange={value=>set(0,value)}/><Wheel buttonId="birth_wheel_minute" label={document.documentElement.lang==='zh'?'分钟':'minute'} min={0} max={59} value={parts[1]} text={pad} onChange={value=>set(1,value)}/></>}</div><button id="birth-picker-confirm" data-astro-button={'birth_'+kind+'_confirm'} type="button" onClick={()=>onConfirm(parts.map(pad).join(kind==='date'?'-':':'))}>{copy.ui.confirm}</button><button id="birth-picker-close" data-astro-button={'birth_'+kind+'_close'} type="button" onClick={onClose}>{copy.ui.close}</button></dialog>
}

export default function BirthForm(){
  const params=useMemo(()=>new URLSearchParams(location.search),[]);const initialLanguage=(document.documentElement.lang||'th') as Language;
  const [language,setLanguage]=useState<Language>(countries[initialLanguage]?initialLanguage:'th');const copy=(window.fateBirthCopies?.[language]||window.fateBirthCopies?.th) as Copy;
  const topic=params.get('reading')==='love'||params.get('topic')==='love'?'love':params.get('topic')==='career'?'career':'life';const career=topic==='career';
  const requestedFocus = params.get('focus') || params.get('topic');
  const focus = focusOptions.find(item => item === requestedFocus) || (career ? 'career' : 'relationship');
  const [languageOpen,setLanguageOpen]=useState(false);const [date,setDate]=useState('');const [time,setTime]=useState('');const [unknown,setUnknown]=useState(false);const [picker,setPicker]=useState<Picker>(null);
  const [city,setCity]=useState('');const [place,setPlace]=useState<Place|null>(null);const [optionsOpen,setOptionsOpen]=useState(false);
  const [lookup,setLookup]=useState<CityLookup>();const [searchNonce,setSearchNonce]=useState(0);
  const [message,setMessage]=useState('');const [busy,setBusy]=useState(false);
  const cityRef=useRef<HTMLInputElement>(null);const blockedClick=useRef({until:0,x:0,y:0});
  const cityGesture=useRef<CityGesture|undefined>(undefined);
  useEffect(()=>{const close=(event:KeyboardEvent)=>{if(event.key!=='Escape')return;setLanguageOpen(false);setOptionsOpen(false);setPicker(null)};document.addEventListener('keydown',close);return()=>document.removeEventListener('keydown',close)},[]);
  const country=countries[language];const maxDate=today(place?.timeZone);const words={...copy.jy,...copy.jy.portrait,formTitle:!career&&language!=='zh'?copy.marriage.title:copy.jy.formTitle,formCaption:!career&&language!=='zh'?copy.marriage.form_hint:copy.jy.formCaption};
  const query=city.trim();
  const activeLookup=lookup?.country===country&&lookup.query===query&&lookup.attempt===searchNonce?lookup:undefined;
  // Ship the first few directory entries so opening the empty list never has to wait for the network.
  const options=activeLookup?.items??(query?noCities:starterCities[country]??noCities);
  const searching=!activeLookup&&!options.length;
  const searchError=activeLookup?.failed===true;
  const placeName=(item:Place)=>language==='zh'?item.nameChinese||item.nameEnglish:language==='th'?item.nameThai||item.nameEnglish:item.nameEnglish;
  const actionTopic=topic==='career'?'life':topic;const action=copy.jy.topics[actionTopic].action;
  const dateLabel=date?new Intl.DateTimeFormat(language,{year:'numeric',month:'long',day:'numeric',calendar:'gregory',timeZone:'UTC'}).format(new Date(date+'T00:00:00Z')):copy.jy.dateParts.placeholder;
  useEffect(()=>{const host=document.getElementById('fate-birth');if(host)host.hidden=false;document.documentElement.setAttribute('data-birth-visible','');window.fateBoot?.ready?.();return()=>document.documentElement.removeAttribute('data-birth-visible')},[]);
  useEffect(()=>{document.documentElement.lang=language;document.title=copy.jy.title;const url=new URL(location.href);url.searchParams.set('lang',language);history.replaceState(history.state,'',url);setPlace(null);setCity('');setOptionsOpen(false)},[language]);
  useEffect(()=>{
    if(!optionsOpen)return;
    const keep=()=>cityRef.current?.scrollIntoView({block:'center',behavior:'auto'});
    const frame=requestAnimationFrame(keep);
    const viewport=window.visualViewport;
    viewport?.addEventListener('resize',keep);
    return()=>{cancelAnimationFrame(frame);viewport?.removeEventListener('resize',keep);};
  },[optionsOpen]);
  useEffect(()=>{
    if(!optionsOpen)return;
    const controller=new AbortController();
    const timer=setTimeout(async()=>{
      const request={country,query,attempt:searchNonce};
      try{
        const params=new URLSearchParams({country,level:['CN','TH'].includes(country)?'locality':'city',query,offset:'0'});
        const response=await fetch('/api/thai-locations?'+params,{signal:controller.signal});
        if(!response.ok)throw Error();
        const result=await response.json();
        if(!Array.isArray(result?.items))throw SyntaxError('places');
        const items=result.items.filter((item:Place)=>item.countryCode===country);
        if(!controller.signal.aborted)setLookup({...request,items});
      }catch(error){
        if(controller.signal.aborted)return;
        setLookup({...request,failed:true});
        setMessage(copy.ui.network);
        window.fateH5?.trackFailure?.('/api/thai-locations',error instanceof SyntaxError?'badResult':'network','GET');
      }
    },query?180:0);
    return()=>{clearTimeout(timer);controller.abort();};
  },[query,country,optionsOpen,searchNonce]);
  const choose=(item:Place,point?:{x:number;y:number},trusted=false)=>{if(trusted)try{window.fateH5?.trackButtonClick?.('birth_city_choose')}catch{};if(point)blockedClick.current={until:performance.now()+500,...point};setPlace(item);setCity(placeName(item));setOptionsOpen(false);setMessage('');cityRef.current?.blur()};
  useEffect(()=>{const block=(event:MouseEvent)=>{const pending=blockedClick.current;if(performance.now()>=pending.until)return;const nearby=Math.hypot(event.clientX-pending.x,event.clientY-pending.y)<40;if(!nearby)return;blockedClick.current.until=0;event.preventDefault();event.stopImmediatePropagation()};document.addEventListener('click',block,true);return()=>document.removeEventListener('click',block,true)},[]);
  useEffect(()=>{
    const menu=document.getElementById('birth-options');
    if(!menu||!optionsOpen)return;
    const down=(event:PointerEvent)=>{
      if(event.pointerType==='mouse')return;
      const button=(event.target as Element).closest<HTMLButtonElement>('button[role="option"]');
      const item=options.find(place=>place.id===button?.dataset.locationId);
      if(!item)return;
      // Keep the pressed city even if the full directory arrives before the finger lifts.
      cityGesture.current={pointer:event.pointerId,y:event.clientY,scroll:menu.scrollTop,moved:false,item};
      try{menu.setPointerCapture(event.pointerId);}catch{}
    };
    const move=(event:PointerEvent)=>{
      const gesture=cityGesture.current;
      if(!gesture||gesture.pointer!==event.pointerId)return;
      const delta=gesture.y-event.clientY;
      if(Math.abs(delta)>6)gesture.moved=true;
      if(!gesture.moved)return;
      menu.scrollTop=gesture.scroll+delta;
      event.preventDefault();
      event.stopPropagation();
    };
    const finish=(event:PointerEvent,cancelled=false)=>{
      const gesture=cityGesture.current;
      if(!gesture||gesture.pointer!==event.pointerId)return;
      cityGesture.current=undefined;
      try{menu.releasePointerCapture(event.pointerId);}catch{}
      event.preventDefault();
      event.stopPropagation();
      if(!cancelled&&!gesture.moved)choose(gesture.item,{x:event.clientX,y:event.clientY},event.isTrusted);
    };
    const up=(event:PointerEvent)=>finish(event);
    const cancel=(event:PointerEvent)=>finish(event,true);
    menu.addEventListener('pointerdown',down);
    menu.addEventListener('pointermove',move,{passive:false});
    menu.addEventListener('pointerup',up);
    menu.addEventListener('pointercancel',cancel);
    return()=>{
      menu.removeEventListener('pointerdown',down);
      menu.removeEventListener('pointermove',move);
      menu.removeEventListener('pointerup',up);
      menu.removeEventListener('pointercancel',cancel);
    };
  },[options,language,optionsOpen]);
  const visit=()=>{try{return JSON.parse(window.fateH5?.visitContext?.()||'{}')}catch{return {}}};
  const track=(action:string)=>{try{const context=visit();const owner=context.id&&window.fateH5?.ownerKey?.();if(owner)window.fateH5?.trackActivity?.(JSON.stringify({...context,activity:{page:'birth_form',action}}),owner,'/api/landing/visits')}catch{}};
  const arrivalRecorded = useRef(false);
  useEffect(() => {
    const recordArrival = () => {
      if (arrivalRecorded.current || busy || document.visibilityState !== 'visible' ||
          document.getElementById('fate-birth')?.hidden ||
          document.getElementById('fate-generation-status')?.hidden === false) return;
      // Count the displayed homepage even when the visitor never submits the form.
      track('view');
      arrivalRecorded.current = true;
    };
    const frame = requestAnimationFrame(recordArrival);
    document.addEventListener('visibilitychange',recordArrival);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('visibilitychange',recordArrival);
    };
  },[busy]);
  const request = async (path:string, body?:unknown, id?:string, deadline = performance.now() + submissionBudgetMs) => {
    const owner = window.fateH5?.ownerKey?.() || '';
    const context = visit();
    const headers:Record<string,string> = {'Accept-Language':language,'X-Report-Key':owner};
    if (context.id) headers['X-Visit-Id'] = context.id;
    if (body) headers['Content-Type'] = 'application/json';
    if (id) headers['Idempotency-Key'] = id;
    let last:unknown = Error('network');
    for (let attempt = 0; attempt < 3; attempt++) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) break;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(),Math.min(8000,remaining));
      try {
        const response = await fetch(path,{method:body ? 'POST' : 'GET',headers,cache:'no-store',signal:controller.signal,
          body:body ? JSON.stringify(body) : undefined});
        if (!response.ok) throw Object.assign(Error(response.status === 429 ? 'busy' : 'network'),{status:response.status});
        return await response.json();
      } catch (error) {
        last = error;
        const status = (error as {status?:number}).status;
        if (status && status < 500) break;
      } finally { window.clearTimeout(timer); }
      const delay = 300 * (attempt + 1);
      if (attempt === 2 || performance.now() + delay >= deadline) break;
      await new Promise(resolve => window.setTimeout(resolve,delay));
    }
    throw last;
  };
  const openReport = (report:LifeReport) => {
    const id = report?.id;
    if (typeof id !== 'string' || !/^[-_A-Za-z0-9]{8,128}$/.test(id)) throw Error('bad');
    const pending = history.state?.[submissionKey];
    if (pending) saveSubmission({...pending,reportId:id});
    try { sessionStorage.setItem('active-preview',id); } catch {}
    const navigate = () => {
      const url = new URL('report.html',document.baseURI);
      url.search = new URLSearchParams({id,lang:language}).toString();
      history.replaceState({...history.state,openingReport:id},'',url);
      saveSubmission(null);
    };
    if (!window.fateOpenReactReport?.(id,report,navigate)) {
      throw Error('report_view_unavailable');
    }
  };
  const submit = async (event:FormEvent) => {
    event.preventDefault();
    if (busy) return;
    track('click_generate_report');
    if (!date || date < '1901-01-01' || date > maxDate) {
      setMessage(copy.ui.invalidDate);
      document.getElementById('birth-date-trigger')?.focus();
      track('invalid_form');
      return;
    }
    if (!unknown && !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) {
      setMessage(copy.ui.timeRequired);
      document.getElementById('birth-time-trigger')?.focus();
      track('invalid_form');
      return;
    }
    if (!place || place.countryCode !== country || !place.timeZone) {
      setMessage(copy.ui.invalidPlace);
      cityRef.current?.focus();
      setOptionsOpen(true);
      track('invalid_form');
      return;
    }
    setBusy(true);
    setMessage('');
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    const input = {report_kind:focus === 'relationship' ? 'marriage' : 'fortune',focus,
      profile:{display_name:'',birth_date:date,birth_time:unknown ? null : time,birthplace:`${place.nameEnglish || ''}, ${place.countryCode}`,
        timezone:place.timeZone,language,country_code:place.countryCode,location_id:place.id || null,latitude:null,longitude:null},
      year:new Date().getFullYear()};
    const startedAt = performance.now();
    const deadline = startedAt + submissionBudgetMs;
    window.dispatchEvent(new CustomEvent('fate-generation-state',{detail:{profile:input.profile,startedAt}}));
    const status = document.getElementById('fate-generation-status');
    if (status) status.hidden = false;
    const owner = window.fateH5?.ownerKey?.() || '';
    const path = location.pathname + location.search;
    const previous = savedSubmission();
    const sameSubmission = previous?.sent === true && previous.owner === owner && previous.path === path
      && JSON.stringify(previous.input) === JSON.stringify(input);
    const context = visit();
    const record = {id:sameSubmission ? previous.id : uuid(),owner,input,place,language,path,visit:context};
    try {
      const [config,consent] = await Promise.all([request('/api/landing/config',undefined,undefined,deadline),
        request('/api/landing/consents',{notice_version:noticeVersion,granted:true},undefined,deadline)]);
      if (config?.notice_version !== noticeVersion || consent?.accepted !== true) throw Error('consent');
      track('generate');
      saveSubmission({...record,sent:true});
      const report = await request('/api/life-reports?wait=false',{...input,...(context.id ? {landing_visit:context} : {})},record.id,deadline);
      openReport(report);
    } catch (error) {
      setBusy(false);
      if (status) status.hidden = true;
      const reason = (error as Error).message;
      setMessage(reason === 'consent' ? copy.jy.consentError : reason === 'bad' ? copy.ui.badResult
        : reason === 'busy' ? copy.generation.busy : copy.ui.network);
    }
  };
  useEffect(()=>{let active=true;const saved=savedSubmission();if(!saved?.id||saved.path!==location.pathname+location.search||saved.owner!==window.fateH5?.ownerKey?.())return;
    if (saved.sent !== true) {
      saveSubmission(null);
      return;
    }
    const profile = saved.input?.profile;
    if (profile?.birth_date && Number.isFinite(Date.parse(profile.birth_date + 'T00:00:00Z'))) {
      setDate(profile.birth_date);
      setTime(profile.birth_time || '');
      setUnknown(profile.birth_time === null);
      if (saved.place?.id && saved.place.timeZone) {
        setPlace(saved.place);
        setCity(placeName(saved.place));
      }
    }
    setBusy(true);
    const status = document.getElementById('fate-generation-status');
    if (status) status.hidden = false;
    window.dispatchEvent(new CustomEvent('fate-generation-state',{detail:{profile:saved.input?.profile}}));
    const deadline = performance.now() + submissionBudgetMs;
    void (async () => {
      try {
        let report;
        try { report = await request('/api/life-reports/submissions/' + encodeURIComponent(saved.id),undefined,undefined,deadline); }
        catch (error) { if ((error as {status?:number}).status !== 404) throw error; }
        if (!report) report = await request('/api/life-reports?wait=false',{...saved.input,...(saved.visit?.id ? {landing_visit:saved.visit} : {})},saved.id,deadline);
        if (active) openReport(report);
      } catch {
        if (active) {
          setBusy(false);
          if (status) status.hidden = true;
          setMessage(copy.ui.network);
        }
      }
    })();
    return () => { active = false; };
  },[]);
  return <><header className="birth-header"><div className="birth-brand">✦ FATE</div><div id="birth-language-picker"><button type="button" id="birth-language" data-astro-button="birth_language" aria-haspopup="listbox" aria-expanded={languageOpen} disabled={busy} onClick={()=>setLanguageOpen(value=>!value)}>{languages.find(item=>item.id===language)?.label}</button><div id="birth-languages" role="listbox" hidden={!languageOpen}>{languages.map(item=><button type="button" key={item.id} data-language={item.id} data-astro-button={'birth_language_'+item.id} aria-current={item.id===language} onClick={()=>{setLanguage(item.id);setLanguageOpen(false)}}>{item.label}</button>)}</div></div></header><div id="birth-content"><section className="birth-portrait"><img src="assets/assets/images/astrologer-900.webp" alt="" width="1199" height="1312" decoding="async"/><div className="birth-name"><strong>{words.name}</strong><small>{words.role}</small></div><div className="birth-caption"><h1>{words.headline}</h1><p>{words.note}</p></div></section><form id="birth-form" noValidate onSubmit={submit}><h2>{words.formTitle}</h2><p className="birth-hint">{words.formCaption}</p><label htmlFor="birth-date-trigger"><span id="birth-date-label">{copy.jy.date}</span><small>{copy.jy.calendar}</small></label><input id="birth-date" type="date" min="1901-01-01" max={maxDate} value={date} readOnly required hidden/><button className="birth-picker-trigger" id="birth-date-trigger" data-astro-button="birth_date_open" type="button" aria-haspopup="dialog" aria-controls="birth-picker" aria-labelledby="birth-date-label birth-date-value" disabled={busy} onClick={()=>setPicker('date')}><span id="birth-date-value">{dateLabel}</span><span className="birth-picker-icon birth-picker-calendar" aria-hidden="true"/></button><div className="birth-row"><label id="birth-time-label" htmlFor="birth-time-trigger">{copy.jy.time}</label><label className="birth-check"><input type="checkbox" id="birth-unknown" data-astro-button="birth_unknown_time" checked={unknown} disabled={busy} onChange={event=>setUnknown(event.target.checked)}/><span>{copy.jy.unknown}</span></label></div><input id="birth-time" type="time" value={time} readOnly required hidden disabled={unknown}/><button className="birth-picker-trigger" id="birth-time-trigger" data-astro-button="birth_time_open" type="button" aria-haspopup="dialog" aria-controls="birth-picker" aria-labelledby="birth-time-label birth-time-value" disabled={unknown||busy} onClick={()=>setPicker('time')}><span id="birth-time-value">{time||'--:--'}</span><span className="birth-picker-icon birth-picker-clock" aria-hidden="true"/></button><label htmlFor="birth-city">{copy.jy.city}</label><div className={`birth-location ${optionsOpen?'options-open':''}`}><div id="birth-options-shield" aria-hidden="true" hidden={!optionsOpen}
    onPointerDown={event=>{
      event.currentTarget.setPointerCapture(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    }}
    onPointerUp={event=>{
      event.preventDefault();
      event.stopPropagation();
      // Focusing the city field can scroll the shield under a press that began on the input.
      if (event.currentTarget.hasPointerCapture(event.pointerId)) setOptionsOpen(false);
    }}/><input ref={cityRef} id="birth-city" data-astro-button="birth_city_open" type="search" role="combobox" aria-autocomplete="list" aria-controls="birth-options" aria-expanded={optionsOpen} maxLength={80} autoComplete="off" required disabled={busy} placeholder={copy.jy.citySearch} value={city} onFocus={()=>setOptionsOpen(true)} onClick={()=>setOptionsOpen(true)} onChange={event=>{setCity(event.target.value);setPlace(null);setOptionsOpen(true)}}/>
    <div id="birth-options" role="listbox" hidden={!optionsOpen} style={{touchAction:'pan-y',overscrollBehavior:'contain'}} onPointerDown={event=>event.stopPropagation()}>
      {searching&&<p>{copy.jy.regionPending}</p>}
      {options.map(item=><button type="button" role="option" data-astro-button="birth_city_choose" data-astro-manual
        data-location-id={item.id} key={item.id} onClick={event=>choose(item,undefined,event.isTrusted)}>
        {placeName(item)}<small>{[language==='zh'?item.provinceNameChinese:language==='th'?item.provinceNameThai:item.provinceNameEnglish,item.nameEnglish].filter((value,index,list)=>value&&value!==placeName(item)&&list.indexOf(value)===index).join(' · ')}</small>
      </button>)}
      {searchError&&<button data-astro-button="birth_city_retry" type="button" data-next onClick={()=>setSearchNonce(value=>value+1)}>{copy.jy.regionRetry}</button>}
      {!searching&&!searchError&&!options.length&&<p>{copy.ui.noCity}</p>}
    </div></div>
        <p id="birth-message" role="status" aria-live="polite">{message}</p><p className="birth-consent">{copy.jy.submitConsent}</p><button type="submit" id="birth-submit" data-astro-button="birth_submit" disabled={busy}>{busy?copy.generation.preview:action}</button><button type="button" id="birth-retry" data-astro-button="birth_retry" hidden={!message} onClick={()=>setMessage('')}>{copy.generation.retry}</button>
        <section className="birth-themes"><h3>{copy.jy.topicLabel}</h3><div id="birth-boards">
          {copy.themes.map((group,index)=><div className="birth-board" key={index}>
            <img className="birth-art" {...themeArtwork[index]} alt="" decoding="async" fetchPriority="low"/>
            <ul>{group.map(title=><li key={title}>{title}</li>)}</ul>
          </div>)}
        </div></section>
      </form><footer><p>{copy.jy.disclaimer}</p></footer></div>{picker&&<DateTimePicker kind={picker} copy={copy} date={date} time={time} maxDate={maxDate} onClose={()=>setPicker(null)} onConfirm={value=>{if(picker==='date')setDate(value);else setTime(value);setPicker(null)}}/>}</>;
}
