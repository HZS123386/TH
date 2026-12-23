import { useMemo, useState, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, Download, Search } from 'lucide-react';
import { MetaSync } from './MetaSync';
import { clock, dialogMeasures, dialogVisitMeasures, dimensions, download, entryLabel, measures, money, num, parseMedia, mediaBatches, ratio,
  type Dashboard, type Dimension, type Filter, type Host, type Media, type Metric } from './metrics';

type Cell = string|number|null;
const devices:Record<string,string>={mobile:'移动端',desktop:'电脑',unknown:'未知'};
const states:Record<string,string>={none:'未建单',unpaid:'未支付',pending:'待支付',paid:'已核实',failed:'失败',review:'待核查',cancelled:'已关闭',prepare_failed:'预建异常'};
const actions:Record<string,string>={view:'进入页面',click_welcome_start:'开始问卷',select_birth_date:'选择出生日期',
  select_birth_time:'选择出生时间',select_birthplace:'选择出生地',click_generate_report:'点击生成报告',generate:'开始生成',
  retry_generation:'重试生成',generation_failed:'生成失败',report_ready:'报告已展示',click_line:'点击 LINE',
  line_qr_shown:'显示二维码',open_payment:'点击支付',open_cashier:'发起跳转',cashier_failed:'跳转失败',browser_prerender:'浏览器预渲染'};
function Table({title,heads,rows,note,tools,formats={},action,sortBy=-1}:{
  title:string;heads:string[];rows:Cell[][];note:string;tools?:ReactNode;formats?:Record<number,(v:number)=>string>;
  action?:(row:Cell[])=>ReactNode;sortBy?:number;
}){
  const [sort,setSort]=useState({i:sortBy,desc:true});
  const sorted=useMemo(()=>sort.i<0?rows:[...rows].sort((a,b)=>{
    const x=a[sort.i],y=b[sort.i];
    if(x==null||y==null) return x==null?(y==null?0:1):-1;
    return (sort.desc?-1:1)*(typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y),'zh-CN'));
  }),[rows,sort]);
  return <section className="panel overflow-hidden">
    <div className="bar justify-between px-4 pt-4">
      <h2>{title}</h2>
      <div className="bar text-xs">{tools}
        <button className="action" disabled={!rows.length} onClick={()=>download([heads,...sorted.map(row=>row.slice(0,heads.length))],title)}><Download size={14}/>导出 CSV</button>
      </div>
    </div>
    <p className="note px-4 py-3">{note}</p>
    <div className="scroll"><table className="w-full text-xs">
      <thead><tr>{heads.map((h,i)=><th key={h} aria-sort={sort.i!==i?'none':sort.desc?'descending':'ascending'}>
        <button className="inline-flex items-center gap-1 hover:text-indigo-700" onClick={()=>setSort({i,desc:sort.i===i?!sort.desc:true})}>{h}
          {sort.i===i&&(sort.desc?<ArrowDown size={12}/>:<ArrowUp size={12}/>)}</button>
      </th>)}{action&&<th>操作</th>}</tr></thead>
      <tbody>{sorted.map((row,k)=><tr key={k}>{row.slice(0,heads.length).map((x,i)=>
        <td key={i} className={i===0?'max-w-[210px] truncate font-medium text-slate-800':'text-slate-700'} title={String(x??'')}>
          {x===null?'—':typeof x==='number'?(formats[i]??num)(x):x}
        </td>)}{action&&<td>{action(row)}</td>}</tr>)}</tbody>
    </table></div>
    {!rows.length&&<div className="p-8 text-center text-slate-500">当前筛选下暂无记录</div>}
  </section>;
}

export function Pages({data}:{data:Pick<Dashboard, 'page_metrics'|'activity_labels'>}) {
  const stats=new Map(data.page_metrics.map(row=>[row.page,row]));
  const names=data.activity_labels.pages;
  const pages=new Set([...Object.keys(names).filter(k=>k!=='sky'),...stats.keys()]);
  return <Table title="页面访问与停留" note="按前台可见时长计时。每次进入页面取最大的累计时长，切到后台暂停。完整报告从正文展示起计时，赠礼弹窗单独记录。连续 30 分钟无活动后，将最后一个可见页面计为退出。"
    heads={['页面','访客','访问','浏览次数','平均停留 (秒)','中位 (秒)','P90 (秒)','累计停留 (秒)','退出次数']}
    rows={[...pages].map(key=>{
      const p=stats.get(key);
      return [names[key]||key,p?.people??0,p?.visits??0,p?.views??0,
        ...[p?.avg_ms,p?.median_ms,p?.p90_ms,p?.total_ms].map(v=>v==null?null:v/1000),p?.exits??0];
    })}/>;
}

export function Events({data}:{data:Pick<Dashboard, 'events'|'activity_labels'>}) {
  const [page,setPage]=useState(''),[kind,setKind]=useState(''),[pattern,setPattern]=useState('');
  const labels=data.activity_labels;
  const names:Record<string,string>={...actions,...labels.actions,...labels.buttons};
  const hits=new Set(data.events.map(e=>e.action));
  const missing=page?[]:Object.keys(names).filter(k=>!hits.has(k)&&!k.startsWith('btn_color_'));
  const all=[...data.events,...missing.map(action=>({page:'',action,events:0,people:0,visits:0,last_at:0}))];
  const pages=Object.entries(labels.pages).filter(([key])=>key!=='sky'||page===key||data.events.some(e=>e.page===key));
  const rows=all.filter(e=>(!page||e.page===page)&&(!kind||(kind==='button'?e.action.startsWith('btn_'):kind==='business'?!e.action.startsWith('btn_'):e.events>0))
    && (e.action+' '+(names[e.action]||'')).toLowerCase().includes(pattern.trim().toLowerCase())).map(e=>[
      names[e.action]||e.action,e.action,labels.pages[e.page]||e.page||'暂未触发',e.events,e.people,e.visits,e.last_at?clock(e.last_at):null]);
  return <Table title="埋点明细" sortBy={3} note="按事件与所在页面统计。人数按浏览器去重，停留心跳和页面前后台切换不计入点击。全部页面下可查看尚未触发的埋点。"
    tools={<><select value={page} aria-label="埋点页面" onChange={e=>setPage(e.target.value)}>
      <option value="">全部页面</option>{pages.map(([k,v])=><option key={k} value={k}>{v}</option>)}
    </select><select aria-label="埋点类别" value={kind} onChange={e=>setKind(e.target.value)}>
      <option value="">全部类型</option><option value="button">按钮点击</option><option value="business">业务事件</option><option value="active">已触发</option>
    </select><label className="relative"><Search size={14} className="absolute left-2.5 top-2.5 text-slate-400"/>
      <input className="w-40 pl-8" type="search" placeholder="事件名称或编号" aria-label="搜索埋点" value={pattern} onChange={e=>setPattern(e.target.value)}/></label></>}
    heads={['事件名称','事件编号','页面','触发次数','触发人数','访问次数','最近触发时间']} rows={rows}/>;
}

export function Visits({data,host,jump,exportQuery}:{data:Dashboard;host:Host;jump:(page:number)=>void;exportQuery:string}){
  return <div className="grid gap-3">
    <Table title="访问轨迹" note="按访问开始时间排序。打开轨迹可以逐条查看操作、各页停留和关联报告。CSV 导出当前页，Excel 导出筛选范围内最多 10,000 条访问。"
      tools={<a className="action" download href={'/api/admin/zxpay/h5-payment/export?'+exportQuery}>导出 Excel</a>}
      heads={['访问时间','入口来源（含推断）','识别依据','进站浏览器','UTM 来源','活动','地区','设备','可见停留 (秒)','订单状态','实收 (THB)','引荐域名','广告组','广告','媒介','素材','关键词','系列 ID','点击生成次数','提交成功次数',...dialogVisitMeasures.map(k=>measures[k])]}
      rows={data.items.map(r=>[clock(r.visited_at),entryLabel('entry',r.traffic?.entry),entryLabel('basis',r.traffic?.basis),entryLabel('browser',r.traffic?.browser),
        r.utm_source||'未标记',r.utm_campaign||'—',r.region_code||'—',devices[r.device]||r.device,
        r.visible_ms==null?null:r.visible_ms/1000,states[r.pay_state]||r.pay_state,r.paid_amount==null?null:r.paid_amount/100,
        ...['referrer','adset_id','ad_id','medium','content','term','id'].map(k=>r.traffic?.[k]||null),r.generate_clicks,r.submissions,
        ...dialogVisitMeasures.map(k=>r[k]),r.id])}
      action={row=><button className="textlink" onClick={()=>host.openVisit(String(row.at(-1)))}>查看轨迹</button>}/>
    <div className="bar justify-end text-xs"><span>共 {num(data.total)} 次访问　{data.page} / {data.last_page} 页</span>
      <button className="action" disabled={data.page<=1} onClick={()=>jump(data.page-1)}>上一页</button>
      <button className="action" disabled={data.page>=data.last_page} onClick={()=>jump(data.page+1)}>下一页</button>
    </div>
  </div>;
}

function MediaEditor({host,reload,data}:{host:Host;reload:()=>void;data:Dashboard}) {
  const [text,setText]=useState(''),[status,setStatus]=useState(''),[busy,setBusy]=useState(false);
  const [preview,setPreview]=useState<ReturnType<typeof parseMedia>>([]);
  const batches=useMemo(()=>mediaBatches(preview),[preview]);
  async function save(){
    if(!preview.length||busy)return;
    setBusy(true);
    let saved=0,changed=0;
    try{
      for(const rows of batches){
        setStatus('已处理 '+saved+' / '+preview.length+' 行…');
        const result=await host.api('/monitor/media',{method:'POST',body:{rows}}) as {updated:number};
        saved+=rows.length;changed+=result.updated;
      }
      setStatus('已处理 '+saved+' 行，更新 '+changed+' 行。');setText('');setPreview([]);
    }catch(err){
      setStatus('已完成 '+saved+' 行。'+(err as Error).message+' 剩余数据可重试。');
      setPreview(preview.slice(saved));
      setText(preview.slice(saved).map(r=>[r.day,r.source,r.campaign,r.impressions,r.clicks,(r.spend_minor/100).toFixed(2)].join(',')).join('\n'));
    }finally{setBusy(false);if(saved)reload()}
  }
  return <details className="panel px-4 py-3">
    <summary className="font-medium text-indigo-700">录入或更新广告平台数据</summary>
    <div className="mt-3 grid gap-3">
      <p className="note">从表格粘贴 6 列，每行一个活动。按北京时间填写日期、来源、活动、展示量、点击量、花费（THB）。用制表符或逗号分隔，无需表头。来源和活动须与 UTM 标签完全一致。单次最多粘贴 1,500 行，系统按行数和字节数分批。手动录入优先于 Meta 自动同步。</p>
      <textarea aria-label="广告日报" rows={3} value={text} placeholder={data.end+',facebook,launch,1000,42,120.00'}
        disabled={busy} onChange={e=>{setText(e.target.value);setPreview([]);setStatus('')}}/>
      <div className="bar">
        {!preview.length?<button className="action" disabled={!text.trim()||busy} onClick={()=>{try{setPreview(parseMedia(text));setStatus('')}catch(e){setStatus((e as Error).message)}}}>检查数据</button>:
        <><span>共 {preview.length} 行，分 {batches.length} 批，合计 {money(preview.reduce((a,r)=>a+r.spend_minor,0))}，将覆盖相同日期、来源及活动的旧数值。</span>
          <button className="action primary" disabled={busy} onClick={save}>确认保存</button></>}
        <span role="status">{status}</span>
      </div>
      {!!data.recent_media.length&&<Table title="已录入的广告日报" note="最近 200 条，按当前日期、渠道和活动筛选。"
        heads={['日期','来源','活动','展示','点击','花费 (THB)','录入方式']} rows={data.recent_media.map(r=>[r.day,r.source,r.campaign,r.impressions,r.clicks,r.spend_minor/100,r.provider==='meta'?'Meta':'手动'])}/>}
      {!!data.media_history.length&&<Table title="广告日报修改历史" note="当前筛选中最近 200 条变更，每次更新保留原值。更多记录可在操作记录查询。"
        heads={['变更时间','操作者','日期','来源','活动','原展示','新展示','原点击','新点击','原花费 (THB)','新花费 (THB)','方式']}
        rows={data.media_history.map(r=>[clock(r.changed),r.actor,r.day,r.source,r.campaign,r.before_values?.impressions??null,r.after_values.impressions,
          r.before_values?.clicks??null,r.after_values.clicks,r.before_values?r.before_values.spend_minor/100:null,r.after_values.spend_minor/100,r.after_values.provider==='meta'?'Meta':'手动'])}/>}
    </div>
  </details>;
}

export function Sources({data,filter,dimension,select,host,reload,focus}:{data:Dashboard;filter:Filter;dimension:Dimension;
  select:(d:Dimension)=>void;host:Host;reload:()=>void;focus:(source:string,campaign:string)=>void}){
  const campaign=dimension==='campaign';
  const canMatch=filter.device==='all'&&filter.browser==='all'&&!filter.region;
  const pairs=new Map<string,{site?:Metric&{tag:string;origin:string};ad?:Media}>();
  for(const row of data.breakdown)pairs.set(JSON.stringify([row.origin,row.tag]),{site:row});
  if(campaign) for(const ad of data.media){
    const key=JSON.stringify([ad.source,ad.campaign]);pairs.set(key,{...pairs.get(key),ad});
  }
  const rows=[...pairs.values()].map(({site,ad})=>{
    const origin=site?.origin||ad?.source||'';
    const tag=site?.tag||ad?.campaign||'';
    const name=dimension==='device'?devices[tag]||tag:
      dimension==='entry'||dimension==='browser'||dimension==='basis'?entryLabel(dimension,tag):tag;
    const spend=ad?.spend;
    return [...(campaign?[origin||'未标记']:[]),name||'未标记',site?.visitors??0,site?.visits??0,site?.intents??0,site?.submitted??0,site?.generated??0,
      site?.viewed??0,site?.clicked??0,site?.buyers??0,ratio(site?.buyers??0,site?.visitors??0),site?.paid??0,(site?.amount??0)/100,
      site?.views?Math.round(site.duration/site.views/100)/10:null,site?.line??0,...dialogMeasures.map(k=>site?.[k]??0),...(campaign?[
        ad?.impressions??null,ad?.clicks??null,ad?ratio(ad.clicks,ad.impressions):null,spend==null?null:spend/100,
        ad?.clicks?Math.round(ad.spend/ad.clicks)/100:null,ad?ad.receipts/100:null,
        ad&&spend?Math.round(ad.receipts/spend*100)/100:null,ad?.days??null,origin,tag]:[])];
  });
  const spend=data.media.reduce((a,m)=>a+m.spend,0);
  const paid=data.media.reduce((a,m)=>a+m.receipts,0);
  return <div className="grid gap-4">
    {campaign&&canMatch&&<div className="panel grid grid-cols-2 gap-4 p-4 md:grid-cols-4">
      {['平台展示','平台点击','投放花费','广告回报 ROAS'].map((label,i)=><div key={label}><small>{label}</small>
        <div className="text-lg font-semibold">{data.media.length?[num(data.media.reduce((a,r)=>a+r.impressions,0)),num(data.media.reduce((a,r)=>a+r.clicks,0)),money(spend),spend?(paid/spend).toFixed(2)+'×':'—'][i]:'未录入'}</div>
      </div>)}
    </div>}
    <Table title="投放与流量来源" heads={[...(campaign?['来源']:[]),campaign?'广告活动':dimensions[dimension],'独立访客','访问次数','点击生成人数','提交成功人数','生成成功人数','预览人数','支付点击人数','付款人数','付费率','实收笔数','实收 (THB)','页均停留 (秒)','LINE 人数',
      ...dialogMeasures.map(k=>measures[k]),...(campaign?['平台展示','平台点击','点击率','花费 (THB)','CPC (THB)','匹配日报实收 (THB)','ROAS','已录入天数']:[])]}
      note={campaign?(canMatch?'平台数据来自广告日报。ROAS 仅用访问日期、来源、活动都与日报匹配的实收除以日报花费。未录入日期的实收仍计入站内总额。':'广告日报没有设备、浏览器和地区拆分，当前仅统计站内数据。'):
        '入口来源优先采用 UTM 标签，再参考引荐域名、内置浏览器和 Meta 链接标识。投放归因要求来源与活动标签齐全。历史缺失数据标为未记录。'}
      tools={<select value={dimension} aria-label="来源分组" onChange={e=>select(e.target.value as Dimension)}>
        {Object.entries(dimensions).map(([k,n])=><option value={k} key={k}>{n}</option>)}
      </select>} rows={rows}
      action={campaign?row=>row.at(-1)&&row.at(-2)?<button className="textlink" onClick={()=>focus(String(row.at(-2)),String(row.at(-1)))}>筛选活动</button>:'—':undefined}/>
    <MetaSync host={host} reload={reload}/>
    <MediaEditor {...{data,host,reload}}/>
  </div>;
}
