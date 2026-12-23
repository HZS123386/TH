import {getCity} from '../regions';
import type { Mode, Profile, Reading } from './profile';

export type User = {username:string; csrf:string; expires:number};
export class StudioError extends Error {
  constructor(readonly status:number, message:string) { super(message); }
}
async function api<T>(path:string, body?:unknown, csrf?:string, signal?:AbortSignal):Promise<T> {
  const res=await fetch('/api/admin/'+path,{
    method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',signal,
    headers:{'X-Admin-Request':'1',...(body?{'Content-Type':'application/json'}:{}),...(csrf?{'X-CSRF-Token':csrf}:{})},
    body:body?JSON.stringify(body):undefined,
  });
  if(!res.ok) {
    const code=String((await res.json().catch(()=>null))?.code??'');
    const message=res.status===401 ? (path==='login'?'账号或密码不正确':'请重新登录')
      : res.status===403 ? '当前会话不可用，请重新登录'
      : code==='studio_generating' ? '当前会话已有报告正在生成。稍后重新打开会话即可查看。'
      : code==='studio_thread_changed' ? '同事已更新该会话。请先复制未保存的内容，再重新载入会话。'
      : code==='studio_thread_missing' ? '未找到该会话，请刷新会话列表。'
      : res.status===413 ? '附件太大，请减少图片数量或裁剪后再试。'
      : path==='studio/recognize' ? '识别未完成，请确认图片清晰，或手动填写资料。'
      : code==='roxy_input_rejected' ? 'RoxyAPI 无法排盘，请核对出生日期、时间和地点。'
      : code==='roxy_local_limit'||code==='roxy_quota' ? 'RoxyAPI 已达到调用限额，请稍后再试。资料已保留。'
      : code.startsWith('roxy_') ? 'RoxyAPI 排盘未完成，本次未生成解读。请稍后重试。'
      : code.startsWith('lunamu_openai_')||code==='studio_incomplete_translation' ? 'GPT 未完成双语解读，资料已保留，请重试。'
      : res.status===429 ? '操作过于频繁，请稍后重试'
      : res.status===422 ? '请核对日期、时间、时区和咨询问题后重试'
      : path==='login'||path==='session' ? '暂时无法连接登录服务，请稍后再试'
      : '本次生成未完成，请稍后重试。已填写的资料会保留。';
    throw new StudioError(res.status,message);
  }
  return res.status===204 ? undefined as T : res.json();
}
export const session=()=>api<User>('session');
export const login=(username:string,password:string)=>api<User>('login',{username,password});
export const logout=(user:User)=>api('logout',{},user.csrf);

export type Notes = Omit<Profile,'city'> & {city_id:string; mode:Mode; year:number; question:string; notes:string; covered:string;reply_to?:string|null};
export type Thread = {id:string; title:string; folder:string; revision:number; archived:boolean; draft:Notes};
export type Summary = Omit<Thread,'draft'> & {birth_date:string; updated_at:string; edited_by:string; total:number};
export type Turn = {id:string; created_at:string; reading:Reading; subject:{
  mode:Mode; window:string; question:string; zone:string; birth_date:string; birth_time:string|null;
  city_id:string; place:string; latitude:number|null; longitude:number|null;reply_to?:string|null;
}};
export type Extracted = Record<'birth_date'|'birth_time'|'place'|'mode'|'year'|'question'|'history'|'covered',string>;
export const threads=(user:User)=>api<Summary[]>('studio/conversations',undefined,user.csrf);
export const openThread=(user:User,id:string)=>api<Thread & {entries:Turn[]}>('studio/conversations/'+encodeURIComponent(id),undefined,user.csrf);
export const saveThread=(user:User,thread:Thread)=>api<{revision:number; updated_at:string}>('studio/conversations',thread,user.csrf);
export const recognize=(user:User,text:string,images:string[],signal:AbortSignal)=>
  api<Extracted>('studio/recognize',{text,images},user.csrf,signal);

export function generate(user:User, thread:Thread, window:string, force:boolean, signal:AbortSignal) {
  const {draft:p}=thread;
  const profile={...p,city:getCity(p.city_id)};
  return api<Turn & {reused:boolean}>('studio/generate',{
    thread_id:thread.id, revision:thread.revision, force, reply_to:p.reply_to||null, mode:p.mode, window, zone:profile.zone,
    birth_date:profile.date, birth_time:profile.time||null,
    latitude:profile.city?.latitude??null, longitude:profile.city?.longitude??null,
    question:p.question.trim(),
  },user.csrf,signal);
}
