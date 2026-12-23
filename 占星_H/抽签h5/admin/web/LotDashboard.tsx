import { useEffect, useState, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { ArrowRight, Download, RotateCcw, Info } from 'lucide-react';
import { columns, labels, notes, day, defaults, units, interval, fmt, pageNames, actions,
  type Report, type Filters, type Key, type View, type Unit, type Split } from './metrics';
import { Bars, Cards, Trend, Empty, Panel, ranks } from './Charts';
import './lots.css';

interface Options {
  view: View;
  api: (path: string, options: {project: string}) => Promise<Report>;
  updated: (time: string) => void;
  expired: () => void;
}
let remembered: Filters | undefined;
const ranges = [[1,'今天'],[-1,'昨天'],[7,'近 7 天'],[30,'近 30 天'],[90,'近 90 天']] as const;
const range = (days: number) => ({start: day(days < 0 ? 1 : days - 1), end: day(days < 0 ? 1 : 0)});
function FilterBar({applied, change, data, pending, download, exporting}: {
  applied: Filters; change: (next: Filters) => void; data?: Report; pending: boolean;
  download: () => void; exporting: boolean;
}) {
  const [draft, set] = useState(applied);
  const [error, warn] = useState('');
  const changed = JSON.stringify(applied) !== JSON.stringify(draft);
  const apply = (next: Filters) => {
    set(next);
    if (!next.start || !next.end || next.start > next.end || next.end > day() || next.start < '2026-01-01')
      return warn('请选择有效的起止日期，结束日期最晚为今天。');
    if (Date.parse(next.end) - Date.parse(next.start) >= 366 * 86400000)
      return warn('每次最多查看 366 天，请缩短日期范围。');
    warn('');
    change(next);
  };
  return <form className="lot-box lot-filters lot:grid lot:gap-3" onSubmit={e => { e.preventDefault(); apply(draft); }}>
    <div className="lot:flex lot:items-center lot:flex-wrap lot:gap-3">
      <div className="lot-unit lot:flex" role="group" aria-label="统计维度">
        {(Object.keys(units) as Unit[]).map(k => <button type="button" key={k}
          aria-pressed={draft.unit === k} onClick={() => apply({...draft, unit:k})}>按{units[k]}</button>)}
      </div>
      <div className="lot-range lot:flex lot:flex-wrap lot:gap-1">
        {ranges.map(([days,text]) => <button key={days} type="button"
          aria-pressed={draft.start === range(days).start && draft.end === range(days).end}
          onClick={() => apply({...draft, ...range(days)})}>{text}</button>)}
      </div>
      <button type="button" className="lot-primary lot-export lot:flex lot:items-center lot:gap-2"
        onClick={download} disabled={pending || !data || changed || exporting}>
        <Download size={15}/>{exporting ? '导出中…' : '导出 Excel'}
      </button>
    </div>
    <div className="lot-fields lot:flex lot:flex-wrap lot:items-end lot:gap-3">
      {(['start','end'] as const).map(key => <label key={key}>{key === 'start' ? '开始日期' : '结束日期'}
        <input type="date" required min="2026-01-01" max={day()} value={draft[key]}
          onChange={e => set({...draft,[key]:e.target.value})}/>
      </label>)}
      {(['source','platform','system'] as const).map(key => {
        const name = key === 'source' ? '来源' : key === 'platform' ? '平台' : '系统';
        const options = key === 'source' ? data?.sourceOptions : key === 'platform' ? data?.platformOptions : data?.systemOptions;
        return <label key={key}>{name}
          <select value={draft[key]} onChange={e => set({...draft,[key]:e.target.value})}>
            <option value="">全部{name}</option>
            {[...new Set([...(options || []), draft[key]])].filter(Boolean).map(x => <option key={x}>{x}</option>)}
          </select>
        </label>;
      })}
      <button className="lot-apply" type="submit">应用筛选</button>
      <button className="lot-reset lot:flex lot:items-center lot:gap-1" type="button" onClick={() => apply(defaults())}>
        <RotateCcw size={13}/>重置
      </button>
    </div>
    {error ? <div className="lot-error" role="alert">{error}</div> :
      <div className="lot-hint">{changed ? '筛选尚未应用。' : ''}{applied.start} 至 {applied.end}　·　北京时间，含首尾两天
        {applied.unit === 'week' ? '，每周一开始' : ''}　·　埋点保留 30 天，24 小时内的补传按发生时间统计。订单保留已有归因。</div>}
  </form>;
}

function Table({title, heads, rows, footer, aside}: {
  title: string; heads: string[]; rows: ReactNode[][]; footer?: ReactNode; aside?: ReactNode;
}) {
  return <Panel title={title} aside={aside}>
    <div className="lot-scroll" tabIndex={0} aria-label={title}>
      <table><thead><tr>{heads.map(name => <th scope="col" key={name}>{name}</th>)}</tr></thead>
        <tbody>{rows.map((row,i) => <tr key={i}>
          {row.map((item,j) => <td key={j}>{item === '' ? '—' : item}</td>)}
        </tr>)}</tbody>
      </table>
    </div>
    {!rows.length && <Empty>所选时间和筛选条件下暂无记录</Empty>}
    {footer}
  </Panel>;
}

function Breakdown({title, name, data, line}: {title:string; name:string; data:Split[]; line?:boolean}) {
  const traffic: Key[] = ['visits','draws','firstPayClicks','resumeClicks','payClicks','clicked','converted','conversion','revenue'];
  const keys: Key[] = line ? [...columns.line, ...traffic] :
    [...traffic,'offers','returnOffers','paidOffers','lineClicks','lineOrderRate'];
  return <Table title={title} heads={[name,...keys.map(k => labels[k])]}
    rows={data.map(v => [v.name, ...keys.map(k => fmt(k,v[k]))])}/>;
}

function Details({view, data, page, onPage}: {view:View; data:Report; page:number; onPage:(v:number) => void}) {
  const reports = view === 'reports';
  const fields: Record<string,string> = reports
    ? {id:'订单前缀',created:'出签时间',title:'签题',language:'语言',topic:'主题',delivery:'解签状态',attempts:'生成次数',failure:'异常类别',started:'最近生成开始',paidAt:'到账时间'}
    : {id:'订单前缀',created:'出签时间',title:'签题',state:'支付状态',issue:'支付提示',pendingHours:'待付小时',verifiedAt:'最近核验成功',
      price:'定价 (THB)',amount:'实付 (THB)',clickedAt:'首次点击支付',walletAt:'首次取得链接',cancelledAt:'最近渠道取消',
      checkFailedAt:'当前查单失败时间',paidAt:'核实到账时间',delivery:'解签状态',source:'来源',entryPlatform:'首次访问平台',
      platform:'出签平台',system:'出签系统'};
  const last = Math.max(1, Math.ceil(data.count/data.pageSize));
  return <Table title={reports ? '付费解签明细' : '出签订单明细'} heads={Object.values(fields)}
    aside={<span className="lot-hint">按出签时间倒序 · 共 {data.count} 笔</span>}
    rows={data.records.map(r => Object.keys(fields).map(k => {
      const v = r[k];
      if (k === 'state' || k === 'delivery') return <span className="lot-status" data-value={v}>{v}</span>;
      if (k === 'title') return '第 ' + r.number + ' 签 · ' + v;
      return typeof v === 'number' ? fmt(k,v) : v ?? '—';
    }))}
    footer={last > 1 && <div className="lot:flex lot:justify-end lot:gap-3 lot:items-center lot:mt-4">
      <button disabled={page <= 1} onClick={() => onPage(page-1)}>上一页</button>{page} / {last}
      <button disabled={page >= last} onClick={() => onPage(page+1)}>下一页</button>
    </div>}/>;
}

function Content({view, data:d, unit, page, onPage}: {view:View; data:Report; unit:Unit; page:number; onPage:(v:number) => void}) {
  const keys = columns[view];
  const steps = (...fields: Key[]) => fields.map(k => ({name: labels[k], value: d.summary[k] || 0}));
  const funnel = <Bars title="出签到完整解签" note="订单数 / 上一步转化率" funnel
    rows={steps('draws','clicked','converted','ready')}/>;
  const side = {
    overview: funnel, funnel,
    orders: <Bars title="出签订单状态" note="同批订单当前状态" rows={steps('unpaid','pending','converted')}/>,
    reports: <Bars title="已付订单交付情况" note="按订单计" rows={steps('waiting','generating','ready','error')}/>,
    fortunes: <Bars title="关注主题" note="出签数" rows={ranks(d.topics,'draws')}/>,
    line: <Bars title="LINE 弹窗展示次数" note="按触发场景统计"
      rows={steps('returnOffers','paidOffers','stayedOffers','reopenedOffers','otherOffers')}/>,
    sources: <Bars title="来源排行" note="访问会话 · 前 6 位" rows={ranks(d.sources,'visits')}/>,
  }[view];
  return <>
    <Cards keys={keys.slice(0,4)} values={d.summary}/>
    <div className="lot-charts lot:grid lot:gap-4">
      <Trend periods={d.periods} choices={keys}/>
      {side}
    </div>
    <p className="lot-note lot:flex lot:items-start lot:gap-2"><Info size={15}/>{notes[view]}</p>
    {view === 'orders' && <div className="lot-pair lot:grid lot:gap-4">
      <Bars title="需核实订单" note={fmt('abnormal',d.summary.abnormal) + ' 笔 · 按当前主要原因归类'}
        rows={steps('remoteErrors','missingWallet','checkErrors','overdue')}/>
      <Bars title="支付操作" note="点击按次统计，取消按订单统计"
        rows={steps('firstPayClicks','resumeClicks','walletBrowser','walletCopy','walletStore','cancelled')}/>
    </div>}
    {view === 'orders' && d.alerts.length > 0 && <Table title="需核实订单"
      aside={<span className="lot-hint">最近 {d.alerts.length} 笔，共 {d.summary.abnormal} 笔 · Excel 出签明细可按支付提示筛选</span>}
      heads={['订单前缀','支付提示','支付状态','出签时间','最近核验成功','当前查单失败时间','来源']}
      rows={d.alerts.map(row => [row.id,row.issue,row.state,row.created,row.verifiedAt,row.checkFailedAt,row.source])}/>}
    {(view === 'orders' || view === 'reports') && <Details view={view} data={d} page={page} onPage={onPage}/>}
    {view === 'fortunes' && <>
      <div className="lot-pair lot:grid lot:gap-4">
        <Bars title="签级分布" note="出签数" rows={ranks(d.grades,'draws')}/>
        <Bars title="热门签文" note="按出签数 · 前 6 位" rows={d.lots.filter(r => r.draws).slice(0,6)
          .map(r => ({name: '第 ' + r.number + ' 签 · ' + r.title, value: Number(r.draws)}))}/>
      </div>
      <Table title="黄大仙百签" aside={<span className="lot-hint">共 {d.lots.length} 签</span>}
        heads={['签号','签题','签级','出签数','点支付订单','已支付','出签支付率','完成解签']}
        rows={d.lots.map(r => [r.number,r.title,r.grade,r.draws,r.clicked,r.converted,fmt('conversion',r.conversion as number | null),r.ready])}/>
    </>}
    {view === 'funnel' && <Bars title="访问到出签" note="同一周期内的去重会话 / 转化率" funnel rows={steps('visits','visitDraws')}/>}
    {(view === 'sources' || view === 'line') && <Breakdown title="渠道表现" name="来源" data={d.sources} line={view === 'line'}/>}
    {view === 'sources' && <>
      <Breakdown title="访问平台" name="平台" data={d.platforms}/>
      <Breakdown title="设备系统" name="系统" data={d.systems}/>
      <Table title="页面与按钮事件" heads={['页面','操作','事件标识','次数','涉及会话']}
        rows={d.events.map(e => [pageNames[e.page] || e.page,actions[e.action] || e.action,e.action,e.count,e.visits])}/>
    </>}
    {view === 'overview' && <div className="lot-pair lot:grid lot:gap-4">
      <Bars title="访问平台" note="访问会话" rows={ranks(d.platforms,'visits')}/>
      <Bars title="LINE 好友邀请" note="按事件次数计" rows={steps('offers','returnOffers','paidOffers','qr','lineClicks','closed')}/>
    </div>}
    <Table title={'按' + units[unit] + '统计'} heads={['统计周期',...keys.map(k => labels[k])]}
      aside={<span className="lot-hint">共 {d.periods.length} 个周期 · 最近在前</span>}
      rows={[[<b>区间汇总</b>, ...keys.map(k => <b>{fmt(k,d.summary[k])}</b>)],
        ...[...d.periods].reverse().map(p => [interval(p), ...keys.map(k => fmt(k,p[k]))])]}/>
    {view === 'overview' && <a href="#lots/orders" className="lot:flex lot:items-center lot:gap-2 lot:justify-end">查看订单与支付 <ArrowRight size={14}/></a>}
  </>;
}

export function LotDashboard({view, api, updated, expired}: Options) {
  const [filters, setFilters] = useState(remembered || defaults);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<Report>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const search = new URLSearchParams({...filters,view}).toString();
  useEffect(() => {
    let alive = true;
    setError('');
    setDownloadError('');
    setLoading(true);
    api('/stats?' + search + '&page=' + page, {project:'lots'}).then(result => {
      if (!alive) return;
      setData(result);
      updated(result.generated);
    }).catch(() => { if (alive) setError('未能读取抽签统计，请刷新重试。'); })
      .finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  }, [search, page, api, updated, filters]);
  async function download() {
    setExporting(true);
    setDownloadError('');
    try {
      const response = await fetch('/api/admin/lots/export?' + search, {credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(60000)});
      if (response.status === 401) { expired(); return; }
      if (response.status === 429) { setDownloadError('已有报表正在导出，请稍后重试。'); return; }
      if (!response.ok || !response.headers.get('Content-Type')?.includes('spreadsheetml.sheet')) throw Error();
      const a = document.createElement('a');
      a.href = URL.createObjectURL(await response.blob());
      a.download = '抽签-' + view + '-按' + units[filters.unit] + '-' + filters.start + '-' + filters.end + '.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch { setDownloadError('导出未完成，请重试或缩短日期范围。'); }
    finally { setExporting(false); }
  }
  return <div className="lot-dash lot:grid lot:gap-4">
    <FilterBar applied={filters} change={f => {remembered = f; setFilters({...f}); setPage(1);}}
      data={data} pending={loading || !!error} download={download} exporting={exporting}/>
    {downloadError && <div className="lot-error" role="alert">{downloadError}</div>}
    {error ? <div role="alert" className="lot-box lot-error">{error}<button onClick={() => setFilters({...filters})}>重新加载</button></div> :
      loading ? <div className="lot-box" role="status">正在读取抽签数据…</div> :
      data && <Content view={view} data={data} unit={filters.unit} page={page} onPage={setPage}/>}
  </div>;
}

export function mount(container: HTMLElement, options: Options) {
  const root = createRoot(container);
  root.render(<LotDashboard {...options}/>);
  return () => root.unmount();
}
