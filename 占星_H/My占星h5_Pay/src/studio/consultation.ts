import {getCity} from '../regions';
import type {Extracted,Notes,Turn} from './client';
import {birthDate,parseProfile,questionIn,questionWindow,todayIn,unknownBirthTime,westernYear} from './profile';
import type {Draft} from './word';

export function asReport(turn:Turn):Draft {
  const t=turn.subject;
  return {profile:{date:t.birth_date,time:t.birth_time||'',place:t.place,city:getCity(t.city_id),zone:t.zone},
    mode:t.mode,window:t.window,reading:turn.reading};
}

const guidanceTopics=/吉凶|宜忌|禁忌|补运|开运|转运|化解报告|เสริมดวง|แก้เคล็ด|แก้ดวง|ข้อควรระวัง/;
function asksForGuidance(text:string) {
  if(!guidanceTopics.test(text))return false;
  if(/报告|解读|รายงาน|吉凶.{0,10}(?:宜忌|禁忌)|补运化解|ข้อควรระวัง.*เสริมดวง|เสริมดวง.*ข้อควรระวัง/.test(text))return true;
  return !/[?？]|ไหม|มั้ย|会不会|能不能|怎么样|ทำอย่างไร|如何/.test(text);
}

export function readIntake(previous:Notes,raw:string,detected?:Extracted):Notes {
  const profile=parseProfile(detected?detected.place:raw);
  const date=detected?birthDate(detected.birth_date):profile.date;
  if(date&&previous.date&&date!==previous.date)throw Error('出生日期与当前会话不同。请核对资料，或新建会话处理另一位客户。');
  const time=detected?(/^([01]\d|2[0-3]):[0-5]\d$/.test(detected.birth_time)?detected.birth_time:''):profile.time;
  const zone=profile.city?.zone||previous.zone;
  const today=todayIn(zone);
  const request=raw.split(/\r?\n/).filter(s=>!birthDate(s)).join(' ').trim();
  const command=raw.replace(/\d{4}\s*年\s*\d{1,2}\s*月\s*\d{1,2}\s*日?/g,'').trim();
  const explicitYear=/明年|今年|年度运势|全年运势|[0-9]{4}\s*年.*(?:运势|吉凶|宜忌)|ปีหน้า|ปีนี้|ดวง.*ปี/.test(command);
  const explicitDay=/今日|今天|วันนี้/.test(command);
  const isQuestion=/[?？]|ไหม|มั้ย|อย่างไร|会不会|能不能|怎么样|如何/.test(command);
  const guidance=!explicitYear&&!explicitDay&&asksForGuidance(command);
  // Keep the birth record and boilerplate report request out of the optional focus.
  const focus=command.match(/(?:重点(?:关注|看看|看|是|了解)?|侧重|问题(?=\s*[:：])|เน้น)\s*[:：]?\s*(.+)/)?.[1];
  const clearTime=!detected&&unknownBirthTime(raw);
  const ask=detected?.question??(guidance?(focus||''):(questionIn(raw)||(!profile.date&&!clearTime?request:'')));
  const mode=detected ? detected.mode
    : guidance ? 'guidance'
    : !isQuestion&&explicitYear ? 'year'
    : !isQuestion&&/今日运势|今天运势|ดวงวันนี้/.test(command) ? 'daily'
    : ask ? 'question' : '';
  const inferred=questionWindow(command,today);
  const year=detected?.year?westernYear(Number(detected.year)):inferred.length===4?Number(inferred):previous.year;
  const history=detected?.history.trim()||'';
  const notes=history&&!previous.notes.includes(history)?[previous.notes,history].filter(Boolean).join('\n'):previous.notes;
  if(notes.length>6000)throw Error('会话备注超过 6000 字，请先精简旧备注。');
  const place=(profile.place||detected?.place||previous.place).slice(0,100);
  const city_id=profile.city?.id||(place===previous.place?previous.city_id:'');
  // Only an explicit correction should clear the saved time. A follow-up or an image can omit it.
  const updatedTime=time||(clearTime?'':previous.time);
  const follow=(!mode||mode==='question')&&city_id===previous.city_id&&updatedTime===previous.time;
  return {...previous,date:date||previous.date,time:updatedTime,zone,
    city_id,place,
    mode:mode==='daily'||mode==='year'||mode==='question'||mode==='guidance'?mode:previous.mode,
    year:Number.isInteger(year)&&year>1800&&year<9999?year:previous.year,
    question:(clearTime&&!mode?previous.question:ask||'').slice(0,1200),notes,covered:(detected?.covered||'').slice(0,600),reply_to:follow?previous.reply_to:null};
}

export function requestWindow(p:Notes,prior?:Turn){
  if(p.mode==='guidance')return 'natal';
  const today=todayIn(p.zone);
  if(p.mode==='year')return String(p.year);
  if(p.mode==='daily')return today;
  const target=questionWindow(p.question,today);
  if(target!==today||/今日|今天|วันนี้|today/i.test(p.question))return target;
  return prior?.subject.window || today;
}
const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\s，。？！,.?!]+/g,'');
function sameScope(draft:Notes,window:string){
  const city=getCity(draft.city_id);
  return ({subject:s}:Turn)=>s.mode===draft.mode&&s.window===window&&s.zone===draft.zone&&
    s.birth_date===draft.date&&(s.birth_time||'')===draft.time&&s.latitude===(city?.latitude??null)&&
    s.longitude===(city?.longitude??null)&&(s.reply_to||null)===(draft.reply_to||null);
}
export function matchReading(turns:Turn[],draft:Notes,window:string){
  const matches=sameScope(draft,window);
  const question=normalize(draft.question);
  return turns.find(t=>matches(t)&&normalize(t.subject.question)===question);
}

// A different focus or imported mention is a prompt to review, never an exact cache hit.
export function repeatNotice(turns:Turn[],draft:Notes,window:string):{message:string;turn?:Turn}|undefined {
  if(draft.mode!=='question'){
    const turn=turns.find(sameScope(draft,window));
    if(turn)return {turn,message:(draft.mode==='guidance'?'已有同一出生资料的吉凶宜忌报告':'已有同一时段的报告')+'，本次关注的问题有所不同。可以先查看旧报告，再决定是否生成。'};
  }
  if(draft.covered)return {message:draft.covered};
  if(draft.mode==='question')return;
  const annual=draft.mode==='year';
  const evidence=draft.notes.split(/[。；;\n]/).find(line=>{
    if(!/已发|已于.{0,12}发|已交付|已提供|已收到|已送达|ส่งให้แล้ว|ส่งแล้ว|ได้รับแล้ว/.test(line)
      ||/未发|未收到|尚未|未交付|未提供|未确认|ยังไม่/.test(line))return false;
    if(draft.mode==='guidance')return guidanceTopics.test(line);
    return annual
      ? (line.includes(window)||line.includes(String(+window+543)))&&/年度|年运|全年|รายปี|ประจำปี/.test(line)
      : birthDate(line)===window&&/日运|今日|当日|每日|รายวัน|ประจำวัน/.test(line);
  });
  if(evidence)return {message:'会话备注里有相关交付记录，请先核对。'+evidence.trim().slice(0,160)};
}
