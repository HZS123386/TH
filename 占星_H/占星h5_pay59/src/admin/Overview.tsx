import { useState } from 'react';
import { BadgeCheck, Clock3, Download, MousePointerClick, UsersRound, Wallet } from 'lucide-react';
import { dialogMeasures, download, duration, grains, measures, money, num, ratio, series, type Dashboard, type Grain, type Measure, type Stage } from './metrics';

const stepNames:Record<string,string>={entry:'首屏可见',start:'开始问卷',submit:'提交成功',ready:'生成预览',view:'看到免费报告',
  pay:'点击支付',link:'取得钱包链接',paid:'核实到账',full:'阅读完整报告',full_line:'报告内点击 LINE'};
function Funnel({rows,labels}:{rows:Stage[];labels:Record<string,string>}){
  return <div className="grid gap-2.5">
    {rows.map((r,i)=><div key={r.step} className="grid grid-cols-[108px_1fr_43px_52px] items-center gap-1.5 text-xs">
      <span className="truncate" title={labels[r.step]}>{labels[r.step]?.replace(/^\d+ · /,'')||r.step}</span>
      <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-indigo-500" style={{width:(r.overall??0)*100+'%',opacity:1-i*.045}}/></div>
      <strong className="text-right font-semibold">{num(r.reached)}</strong>
      <span className="text-right text-slate-500" title="上一步转化率">{r.rate===null?'—':(r.rate*100).toFixed(1)+'%'}</span>
    </div>)}
  </div>;
}

function Trend({data,measure,setMeasure,setGrain}:{data:Dashboard;measure:Measure;setMeasure:(s:Measure)=>void;setGrain:(g:Grain)=>void}){
  const [hover,setHover]=useState<number|null>(null);
  const rows=series(data,measure);
  const fmt=measure==='amount'?money:num;
  const high=Math.max(...rows.map(r=>r.value),measure==='amount'?400:4);
  const scale=Math.ceil(high/4)*4;
  const x=(i:number)=>rows.length===1?300:600*i/(rows.length-1);
  const y=(v:number)=>156-150*v/scale;
  const point=hover!=null?rows[hover]:undefined;
  const line=rows.map((r,i)=>[x(i),y(r.value)].join(',')).join(' ');
  return <div className="panel p-4 sm:p-5">
    <div className="bar justify-between">
      <h2>变化趋势</h2>
      <div className="bar text-xs">
        <select aria-label="趋势指标" value={measure} onChange={e=>setMeasure(e.target.value as Measure)}>
          {Object.entries(measures).map(([k,n])=><option value={k} key={k}>{n}</option>)}
        </select>
        <select aria-label="汇总维度" value={data.grain} onChange={e=>setGrain(e.target.value as Grain)}>
          {Object.entries(grains).filter(([k])=>k!=='hour'||data.start===data.end).map(([k,n])=><option key={k} value={k}>按{n}</option>)}
        </select>
        <button className="action" aria-label="导出趋势" title="导出趋势" onClick={()=>download([['时间',measures[measure]],...rows.map(r=>[r.key,measure==='amount'?r.value/100:r.value])],'趋势-'+data.start)}><Download size={15}/></button>
      </div>
    </div>
    <div className="mt-3 flex min-h-6 items-center justify-between gap-2 text-xs text-slate-500">
      <span className="flex items-center gap-1.5"><span className="size-2 rounded-full bg-indigo-500"/>{measures[measure]}</span>
      {point?<strong className="font-medium text-indigo-800">{point.key.slice(0,data.grain==='hour'?13:10)}{data.grain==='hour'?':00':''}　{fmt(point.value)}</strong>:<span>峰值 {fmt(Math.max(0,...rows.map(r=>r.value)))}</span>}
    </div>
    <div className="mt-2 flex gap-3">
      <div className="flex h-[186px] flex-col justify-between text-right text-[11px] text-slate-500">
        {[4,3,2,1,0].map(n=><span key={n}>{fmt(scale*n/4)}</span>)}
      </div>
      <div className="relative min-w-0 grow">
        <svg viewBox="0 0 600 162" preserveAspectRatio="none" role="img" className="h-[186px] w-full overflow-visible"
          aria-label={measures[measure]+'趋势'} onPointerMove={e=>{
            const rect=e.currentTarget.getBoundingClientRect();
            setHover(Math.max(0,Math.min(rows.length-1,Math.round((e.clientX-rect.left)/rect.width*(rows.length-1)))));
          }} onPointerLeave={()=>setHover(null)}>
          <defs><linearGradient id="trendFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#7567ee" stopOpacity=".25"/><stop offset="100%" stopColor="#7567ee" stopOpacity=".02"/></linearGradient></defs>
          {[0,1,2,3,4].map(i=><line x1="0" x2="600" key={i} y1={y(i*scale/4)} y2={y(i*scale/4)} stroke="#e5e8f0" strokeDasharray="4 4"/>)}
          {rows.length>1&&<><polygon points={'0,156 '+line+' 600,156'} fill="url(#trendFill)"/><polyline points={line} fill="none" stroke="#6558e1" strokeLinejoin="round" strokeWidth="2.3" vectorEffect="non-scaling-stroke"/></>}
          {rows.length<33&&rows.map((row,i)=><circle key={row.key} cx={x(i)} cy={y(row.value)} r={rows.length===1?5:3} fill="#6558e1" stroke="white" strokeWidth="1.5"/>)}
          {point&&hover!==null&&<g><line x1={x(hover)} x2={x(hover)} y1="0" y2="156" stroke="#9084f3" strokeDasharray="4 3"/><circle cx={x(hover)} cy={y(point.value)} r="5" fill="#6054d9" stroke="white" strokeWidth="2"/></g>}
        </svg>
        <div className="flex justify-between text-[11px] text-slate-500">
          {rows.filter((_,i)=>i===0||i===rows.length-1||(i%Math.ceil(rows.length/4)===0&&i<rows.length-1)).map(r=><span key={r.key}>{r.label}</span>)}
        </div>
      </div>
    </div>
    <div className="note mt-4">按北京时间归到访问开始时段。人数在每个时段独立去重，实收按原访问归因。</div>
  </div>;
}

export function LineDialogs({data,measure,select}:{
  data:Pick<Dashboard,'total_metrics'|'start'|'end'|'grain'|'trend'>;
  measure:Measure;select:(measure:Measure)=>void;
}) {
  const m=data.total_metrics;
  const dialogs=[
    {label:'返回挽留',views:'offers',people:m.offer_people,taps:m.offer_clicks,users:m.offer_line_people},
    {label:'支付成功',views:'paid_gifts',people:m.paid_gift_people,taps:m.paid_gift_clicks,users:m.paid_gift_line_people},
  ] as const;
  function exportDialogs() {
    const columns=dialogMeasures.map(key=>series(data,key));
    download([['时间',...dialogMeasures.map(k=>measures[k])],
      ...columns[0].map((row,i)=>[row.key,...columns.map(c=>c[i].value)]),
      ['筛选范围合计',...dialogMeasures.map(k=>m[k])]],'LINE 弹窗-'+data.start+'-'+data.end);
  }
  return <section className="panel p-4 sm:p-5" aria-label="添加 LINE 弹窗">
    <div className="bar justify-between">
      <h2>添加 LINE 弹窗</h2>
      <button className="action" onClick={exportDialogs}><Download size={14}/>导出弹窗统计</button>
    </div>
    <div className="mt-3 grid gap-3 lg:grid-cols-2">
      {dialogs.map(d=><div key={d.views} className="rounded-xl border border-slate-200 px-4 py-3">
        <div className="bar justify-between">
          <h3 className="font-semibold">{d.label}</h3>
          <button className="textlink" aria-pressed={measure===d.views} aria-label={d.label+'展示趋势'}
            onClick={()=>select(d.views)}>{measure===d.views?'趋势已选中':'查看展示趋势'}</button>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
          {([['展示次数',m[d.views]],['展示人数',d.people],['LINE 点击次数',d.taps],['点击人数',d.users]] as const).map(([name,n],i)=>
            <div key={name}><dt className="text-xs text-slate-500">{name}</dt>
              <dd className={'mt-1 text-xl font-semibold tabular-nums '+(i===0?'text-indigo-700':'')}>{num(n)}</dd>
            </div>)}
        </dl>
        <div className="mt-2 flex items-center gap-3 border-t border-slate-100 pt-2 text-xs">
          <span className="text-slate-600">展示后点击率</span>
          <div className="h-1.5 grow overflow-hidden rounded-full bg-slate-100" aria-hidden="true">
            <div className="h-full rounded-full bg-indigo-500" style={{width:d.people?ratio(d.users,d.people):'0%'}}/>
          </div>
          <strong>{ratio(d.users,d.people)}</strong>
        </div>
      </div>)}
    </div>
    <p className="note mt-3">每次弹窗在前台出现计一次，人数按浏览器去重。点击率为点击添加好友按钮或二维码图片的人数占展示人数的比例。手动打开二维码弹窗 {num(m.manual_offers)} 次，单独统计。</p>
  </section>;
}

export function Overview({data,setGrain}:{data:Dashboard;setGrain:(grain:Grain)=>void}) {
  const [survey,setSurvey]=useState(false);
  const [measure,setMeasure]=useState<Measure>('visitors');
  const m=data.total_metrics,s=data.summary;
  const metrics=[
    {id:'visitors',icon:UsersRound,sub:'共 '+num(m.visits)+' 次访问'},
    {id:'views',icon:Clock3,sub:'平均停留 '+duration(m.views?m.duration/m.views:null)},
    {id:'clicked',icon:MousePointerClick,sub:'点击率 '+ratio(m.clicked,m.visitors)},
    {id:'buyers',icon:BadgeCheck,sub:'付费率 '+ratio(m.buyers,m.visitors)},
    {id:'amount',icon:Wallet,sub:num(m.paid)+' 笔核实订单'},
  ] as const;
  return <div className="grid gap-4">
    <section className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" aria-label="核心指标">
      {metrics.map(({id,icon:Icon,sub})=><button key={id} onClick={()=>setMeasure(id)} aria-pressed={id===measure}
        className={'panel px-4 py-3.5 text-left hover:border-indigo-300 '+(id===measure?'ring-1 ring-indigo-400':'')}>
        <span className="flex items-center justify-between gap-2 text-xs text-slate-600">{measures[id]}<Icon className="text-indigo-500" size={16}/></span>
        <span className="mt-1.5 block text-[clamp(19px,2vw,27px)] font-semibold tracking-tight break-all">{id==='amount'?money(m[id]):num(m[id])}</span>
        <small>{sub}</small>
      </button>)}
    </section>
    <LineDialogs data={data} measure={measure} select={setMeasure}/>
    <div className="grid items-start gap-4 xl:grid-cols-[1.55fr_1fr]">
      <div className="grid gap-4">
        <Trend {...{data,measure,setMeasure,setGrain}}/>
        <section className="panel p-4 sm:p-5">
          <h2>报告与支付</h2>
          <p className="note mt-1">点击生成记录提交意图，提交成功以服务端受理为准，生成成功需要免费报告已就绪。</p>
          <div className="mt-3 grid grid-cols-2 gap-4 sm:grid-cols-3">
            {([['投放访问',m.tagged_visits],['点击生成人数',m.intents],['提交成功人数',m.submitted],['生成成功人数',m.generated],['免费报告份数',s.reports],['预览人数',m.viewed],
              ['首次点击建单',s.orders],['取得钱包链接人数',s.link_people],['已生成付费报告',s.ready_paid],
              ['已付费且看过全文',s.paid_full_people],['LINE 点击人数',m.line],['点击生成次数',s.generate_clicks]] as const).map(([label,n])=>
              <div className="border-l-2 border-indigo-100 pl-3" key={label}><small>{label}</small><div className="text-lg font-semibold">{num(n)}</div></div>)}
          </div>
        </section>
      </div>
      <section className="panel p-4 sm:p-5">
        <div className="bar mb-4 justify-between"><h2>{survey ? '问卷 ' + data.survey.length + ' 步转化漏斗' : '转化漏斗'}</h2>
          <div className="rounded-lg bg-slate-100 p-1 text-xs">
            {['支付','问卷'].map((label,i)=><button className="switch" key={label} aria-pressed={survey===!!i} onClick={()=>setSurvey(!!i)}>{label}</button>)}
          </div>
        </div>
        <Funnel rows={survey?data.survey:data.funnel} labels={survey?data.activity_labels.pages:stepNames}/>
        <p className="note mt-4">按浏览器去重，同次访问依次到达才计入下一步。右侧为到达人数和相对上一步的转化率。
          {survey && '新旧问卷按相同的步骤统计，旧版颜色选择保留在页面和事件明细中。'}</p>
        <div className="mt-4 grid gap-2 border-t border-slate-100 pt-4">
          {([['未展示的访问',s.unseen_visits],['预建异常',s.prepare_issues],['客户端丢弃事件',s.dropped_events]] as const).map(([n,v])=>
            <div className="flex justify-between" key={n}><span className="text-slate-600">{n}</span><span className={v?'text-amber-700':''}>{num(v)}</span></div>)}
        </div>
      </section>
    </div>
  </div>;
}
