export const periods = {day:'日',week:'周',month:'月',year:'年',custom:'自定义'} as const;
export const grains = {hour:'小时',day:'日',week:'周',month:'月',year:'年'} as const;
export const dimensions = {campaign:'来源 / 活动',entry:'入口来源（含推断）',browser:'进站浏览器',basis:'识别依据',source:'UTM 来源',medium:'媒介',content:'素材',term:'关键词',id:'广告系列 ID',
  adset_id:'广告组 ID',ad_id:'广告 ID',referrer:'引荐域名',region:'投放地区',device:'设备'} as const;
export const browsers:Record<string,string>={facebook:'Facebook 内置',instagram:'Instagram 内置',line:'LINE 内置',
  webview:'其他内置',chrome:'Chrome',safari:'Safari',other:'其他浏览器',unknown:'未记录'};
const entryNames:Record<string,string>={facebook:'Facebook',instagram:'Instagram',meta:'Meta 链接（平台未知）',other:'其他',unknown:'未知'};
const basisNames:Record<string,string>={utm:'UTM 标签',referrer:'引荐域名',browser:'内置浏览器推断',meta_link:'Meta 链接标识',unknown:'无来源线索'};
export function entryLabel(key:'entry'|'browser'|'basis',value?:string) {
  const names={entry:entryNames,browser:browsers,basis:basisNames}[key];
  return value && Object.prototype.hasOwnProperty.call(names,value) ? names[value] : '未记录';
}
export type Period=keyof typeof periods;
export type Grain=keyof typeof grains;
export type Dimension=keyof typeof dimensions;
export interface Filter {
  period:Period; anchor:string; start_date:string; end_date:string; grain:Grain; source:string;
  device:string; browser:string; utm_source:string; utm_campaign:string; region:string; exclude_test:boolean;
}
export const iso = (d:Date) => d.toISOString().slice(0,10);
export const beijingToday = () => iso(new Date(Date.now()+8*3600000));
const date = (s:string) => new Date(s+'T00:00:00Z');
export const move = (day:string, unit:Period, n:number) => {
  const d=date(day);
  if (unit==='month') d.setUTCMonth(d.getUTCMonth()+n,1);
  else if (unit==='year') d.setUTCFullYear(d.getUTCFullYear()+n,0,1);
  else d.setUTCDate(d.getUTCDate()+n*(unit==='week'?7:1));
  return iso(d);
};
export function defaults(): Filter {
  const today=beijingToday();
  return {period:'week',anchor:today,start_date:move(today,'day',-6),end_date:today,grain:'day',
    source:'all',device:'all',browser:'all',utm_source:'',utm_campaign:'',region:'',exclude_test:true};
}
export function query(f:Filter, dimension:Dimension, page:number) {
  const {period,anchor,start_date,end_date,grain,source,device,utm_source,utm_campaign,region,exclude_test}=f;
  const params=new URLSearchParams({period,device,source,exclude_test:String(exclude_test),page:String(page)});
  if(f.browser && f.browser!=='all') params.set('browser',f.browser);
  if(period==='custom') { params.set('start_date',start_date); params.set('end_date',end_date); }
  else params.set('anchor',anchor);
  if(utm_source) params.set('utm_source',utm_source.trim());
  if(utm_campaign) params.set('utm_campaign',utm_campaign.trim());
  if(region) params.set('region',region.toUpperCase());
  const journey=params.toString();
  const multiDay=period==='custom'?start_date!==end_date:period!=='day';
  params.set('grain',grain==='hour'&&multiDay?'day':grain);
  params.set('dimension',dimension);
  return {journey,monitor:params.toString()};
}
export const num=(v:number) => (v??0).toLocaleString('zh-CN');
export const money=(v:number) => '฿'+(v/100).toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2});
export const ratio=(a:number,b:number) => b ? (a/b*100).toFixed(1)+'%' : '—';
export function duration(ms:number|null) {
  if(ms==null) return '—';
  if(ms<60000) return (ms/1000).toFixed(1)+' 秒';
  const mins=Math.floor(ms/60000);
  return (mins>=60?Math.floor(mins/60)+' 时 ':'')+(mins%60)+' 分 '+Math.floor(ms%60000/1000)+' 秒';
}
export const clock=(epoch:number) => new Date(epoch*1000+28800000).toISOString().slice(0,19).replace('T',' ');
export const measures={visitors:'独立访客',visits:'访问次数',views:'页面浏览',intents:'点击生成人数',submitted:'提交成功人数',generated:'生成成功人数',viewed:'预览人数',
  clicked:'点击支付人数',buyers:'付款人数',paid:'核实订单',amount:'归因实收',line:'LINE 点击人数',
  offers:'返回挽留弹窗展示次数',offer_people:'返回挽留弹窗展示人数',
  offer_clicks:'返回挽留弹窗 LINE 点击次数',offer_line_people:'返回挽留弹窗 LINE 点击人数',
  paid_gifts:'支付成功弹窗展示次数',paid_gift_people:'支付成功弹窗展示人数',
  paid_gift_clicks:'支付成功弹窗 LINE 点击次数',paid_gift_line_people:'支付成功弹窗 LINE 点击人数',
  manual_offers:'手动打开 LINE 二维码弹窗次数'};
export const dialogMeasures=['offers','offer_people','offer_clicks','offer_line_people',
  'paid_gifts','paid_gift_people','paid_gift_clicks','paid_gift_line_people','manual_offers'] as const;
export const dialogVisitMeasures=['offers','offer_clicks','paid_gifts','paid_gift_clicks','manual_offers'] as const;
export type Measure=keyof typeof measures;
export type Metric=Record<Measure,number>&{duration:number;tagged_visits:number};
export type TrendPoint=Metric&{bucket:string};
export interface PageStat {page:string;views:number;people:number;visits:number;exits:number;total_ms:number;avg_ms:number;median_ms:number;p90_ms:number}
export interface EventStat {page:string;action:string;events:number;people:number;visits:number;last_at:number}
export interface Media {source:string;campaign:string;clicks:number;impressions:number;spend:number;days:number;receipts:number}
export type AdValues={impressions:number;clicks:number;spend_minor:number;provider:'meta'|'manual'};
export interface AdRevision {day:string;source:string;campaign:string;changed:number;actor:string;before_values:AdValues|null;after_values:AdValues}
export interface MediaDay extends Omit<Media,'spend'|'days'|'receipts'> {day:string;spend_minor:number}
export type Stage={step:string;reached:number;lost:number|null;overall:number|null;rate:number|null};
export interface Visit extends Pick<Metric,typeof dialogVisitMeasures[number]> {id:string;generate_clicks:number;submissions:number;visited_at:number;utm_source:string;utm_campaign:string;device:string;region_code:string;
  visible_ms:number|null;pay_state:string;paid_amount:number|null;observed:boolean;traffic:Record<string,string>;report_state:string}
export interface Dashboard {
  start:string;end:string;grain:Grain;total:number;page:number;last_page:number;
  total_metrics:Metric; summary:Record<string,number>;trend:TrendPoint[];
  breakdown:(Metric&{tag:string;origin:string})[];media:Media[];recent_media:(MediaDay&AdValues)[];media_history:AdRevision[];
  page_metrics:PageStat[];events:EventStat[];items:Visit[];funnel:Stage[];survey:Stage[];
  activity_labels:{pages:Record<string,string>;buttons:Record<string,string>;actions:Record<string,string>};
}
export type Host = {
  api:(path:string,options?:{method:'POST';body:unknown})=>Promise<unknown>;
  openVisit:(id:string)=>void;showLogin:()=>void;updated:()=>void;
};
export function series(data:Pick<Dashboard,'start'|'end'|'grain'|'trend'>,measure:Measure){
  const {start,end,grain,trend}=data;
  const values=new Map(trend.map(p=>[p.bucket.slice(0,13),p[measure]]));
  const current=date(start);
  if (grain==='week') current.setUTCDate(current.getUTCDate()-(current.getUTCDay()+6)%7);
  if (grain==='month') current.setUTCDate(1);
  if (grain==='year') current.setUTCMonth(0,1);
  const result=[];
  const stop=Math.min(date(end).getTime()+86400000,Date.now()+28800000);
  while(current.getTime()<stop){
    const key=current.toISOString().slice(0,13);
    const label=grain==='hour'?key.slice(11,13)+':00':grain==='year'?key.slice(0,4):grain==='month'?key.slice(0,7):key.slice(5,10);
    result.push({label,key:key.replace('T',' '),value:values.get(key)??0});
    if(grain==='hour') current.setUTCHours(current.getUTCHours()+1);
    else current.setTime(date(move(iso(current),grain,1)).getTime());
  }
  return result;
}

export function parseMedia(text:string):MediaDay[] {
  const rows=text.trim().split(/\r?\n/).filter(s=>s.trim());
  if(rows.length===0 || rows.length>1500) throw Error('一次可粘贴 1 至 1,500 行。');
  const seen=new Set<string>();
  return rows.map((line,i)=>{
    const fields=line.split(/[\t,]/).map(s=>s.trim());
    const [day,source,campaign,impressions,clicks,cost]=fields;
    const key=JSON.stringify([day,source,campaign]);
    const invalid=()=>Error('请核对第 '+(i+1)+' 行的日期、来源、活动、展示、点击和花费。');
    if(fields.length!==6||!/^\d{4}-\d\d-\d\d$/.test(day)||!Number.isFinite(date(day).getTime())||
      day!==iso(date(day))||day>beijingToday()||day<'2000-01-01'||![source,campaign].every(s=>/^[\p{L}\p{M}\p{N}_.~ -]{1,64}$/u.test(s))||
      ![impressions,clicks].every(s=>/^\d+$/.test(s)&&Number(s)<=1e11)||!/^\d+(\.\d{1,2})?$/.test(cost)||Number(cost)>1e9) throw invalid();
    if(seen.has(key))throw Error('同一天、来源和活动只能保留一行，请先合并重复项。');
    seen.add(key);
    return {day,source,campaign,impressions:Number(impressions),clicks:Number(clicks),spend_minor:Math.round(Number(cost)*100)};
  });
}

// Bound each API request by both row count and actual encoded UTF-8 size.
export function mediaBatches(rows:MediaDay[]){
  const groups:MediaDay[][]=[];
  const encoder=new TextEncoder();
  let group:MediaDay[]=[],size=12;
  for(const row of rows){
    const bytes=encoder.encode(JSON.stringify(row)).length+1;
    if(group.length===150||size+bytes>60*1024){
      groups.push(group);group=[];size=12;
    }
    group.push(row);size+=bytes;
  }
  if(group.length)groups.push(group);
  return groups;
}

export function csvValue(value:unknown){
  const text=String(value??'');
  return '"'+(/^[\s]*[=+@-]/.test(text)?"'":"")+text.replaceAll('"','""')+'"';
}
export function download(rows:unknown[][],name:string) {
  const blob=new Blob(['\uFEFF'+rows.map(row=>row.map(csvValue).join(',')).join('\r\n')],{type:'text/csv;charset=utf-8'});
  const url=URL.createObjectURL(blob);
  const link=document.createElement('a');link.href=url;link.download='Pay59-'+name+'.csv';link.click();
  setTimeout(()=>URL.revokeObjectURL(url),5000);
}
