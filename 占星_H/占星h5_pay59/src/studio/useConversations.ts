import {useCallback, useEffect, useRef, useState} from 'react';
import {uuid} from '../session';
import {blank, todayIn} from './profile';
import {openThread, saveThread, StudioError, threads} from './client';
import type {Thread, Summary, Turn, User} from './client';

export function emptyThread():Thread {
  return {id:uuid(),title:'',folder:'',archived:false,revision:0,
    draft:{...blank(),city_id:'',mode:'daily',year:+todayIn('Asia/Bangkok').slice(0,4)+1,question:'',notes:'',covered:''}};
}
export const threadName=(t:Thread)=>t.title.trim()||[t.draft.place,t.draft.date].filter(Boolean).join(' · ')||
  t.draft.question.trim().slice(0,36)||'新建咨询';

export function useConversations(user:User,leave:(message:string)=>void) {
  const [thread,setThread]=useState(emptyThread);
  const [items,setItems]=useState<Summary[]>([]);
  const [entries,setEntries]=useState<Turn[]>([]);
  const [active,setActive]=useState<Turn|null>(null);
  const [loading,setLoading]=useState(true);
  const [dirty,setDirty]=useState(false);
  const [saving,setSaving]=useState(false);
  const [fault,setFault]=useState('');
  const latest=useRef(thread);
  const changed=useRef(false);
  const inflight=useRef<Promise<void>|null>(null);
  const listRequest=useRef(0);
  const fail=useCallback((e:unknown)=>{
    if(e instanceof StudioError && (e.status===401||e.status===403))leave(e.message);
    else setFault(e instanceof StudioError?e.message:'会话服务暂时不可用，请检查网络并重试。');
  },[leave]);
  const refresh=useCallback(async()=>{
    const n=++listRequest.current;
    try{const rows=await threads(user);if(listRequest.current===n)setItems(rows);}
    catch(e){fail(e);}
  },[user,fail]);
  function update(change:Partial<Thread>) {
    latest.current={...latest.current,...change};
    changed.current=true;
    setThread(latest.current);setDirty(true);
  }
  function rememberSelection(id:string) {
    history.replaceState(null,'',location.pathname+location.search+(id?'#'+id:''));
  }
  async function flush():Promise<Thread> {
    if(inflight.current) await inflight.current;
    if(!changed.current) return latest.current;
    if(inflight.current)return flush();
    const snapshot=latest.current;
    setSaving(true);
    const task=saveThread(user,snapshot).then(saved=>{
      if(snapshot.id!==latest.current.id)return;
      const more=latest.current!==snapshot;
      latest.current={...latest.current,revision:saved.revision};
      setThread(latest.current);
      changed.current=more;setDirty(more);setFault('');
      rememberSelection(snapshot.id);
      ++listRequest.current;
      setItems(list=>[{id:snapshot.id,title:snapshot.title,folder:snapshot.folder,archived:snapshot.archived,
        birth_date:snapshot.draft.date,edited_by:user.username,...saved,total:list.find(t=>t.id===snapshot.id)?.total||0},
        ...list.filter(t=>t.id!==snapshot.id)]);
    }).finally(()=>{inflight.current=null;setSaving(false);});
    inflight.current=task;
    await task;
    return changed.current?flush():latest.current;
  }
  async function select(id?:string,reload=false) {
    setLoading(true);
    try {
      if(!reload)await flush();
      const next=id?await openThread(user,id):{...emptyThread(),entries:[]};
      const {entries:turns,...rest}=next;
      const clean:Thread={id:rest.id,title:rest.title,folder:rest.folder,revision:rest.revision,
        archived:rest.archived,draft:rest.draft};
      latest.current=clean;setThread(clean);setEntries(turns);setActive(turns[0]??null);
      changed.current=false;setDirty(false);setFault('');rememberSelection(id||'');
      return true;
    }catch(e){fail(e);return false;}
    finally{setLoading(false);}
  }
  function addTurn(turn:Turn) {
    setEntries(all=>[turn,...all.filter(t=>t.id!==turn.id)]);
    setActive(turn);
    void refresh();
  }
  useEffect(()=>{
    void refresh();
    const id=location.hash.slice(1);
    if(/^[\da-f-]{36}$/i.test(id))void select(id,true);
    else setLoading(false);
  },[]);
  useEffect(()=>{
    if(!dirty||loading||saving||fault)return;
    const timer=window.setTimeout(()=>{void flush().catch(fail);},2300);
    return ()=>clearTimeout(timer);
  },[thread,dirty,saving,loading,fault]);
  useEffect(()=>{
    if(!dirty)return;
    function warn(event:BeforeUnloadEvent){event.preventDefault();event.returnValue=true;}
    window.addEventListener('beforeunload',warn);
    return ()=>window.removeEventListener('beforeunload',warn);
  },[dirty]);
  return {thread,items,entries,active,setActive,loading,dirty,saving,fault,fail,update,flush,select,refresh,addTurn};
}
