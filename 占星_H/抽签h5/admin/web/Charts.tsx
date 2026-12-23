import { useState, type ReactNode } from 'react';
import { BarChart3, FileCheck2, MousePointerClick, Wallet, Users, ScrollText, MessagesSquare, Percent, CircleAlert, ChartNoAxesCombined, Eye, Undo2, CircleCheck } from 'lucide-react';
import { fmt, interval, labels, ratio, type Key, type Metrics, type Bucket, type Split } from './metrics';

const colors = ['#6759D9', '#178679', '#3774C9', '#AC6817', '#AB589D'];
const hints: Partial<Record<Key,string>> = {
  visits: '按会话去重', draws: '每次建单计一次', conversion: '同批已付 ÷ 出签数', revenue: '按核实到账时间',
  payments: '按核实到账时间', clicked: '按订单去重', cashiers: '按订单去重', converted: '按原出签时间',
  completion: '完成解签 ÷ 同批已付', owners: '按设备标识去重', lineRate: '按展示会话去重', lineClicks: '前往 LINE 的次数',
  lineOrderRate: '按订单去重 · 展示后 24 小时', payClicks: '首次支付点击 + 续付点击',
  offers: '所有 LINE 邀请弹窗的展示次数', returnOffers: '含续付后返回，按次统计', paidOffers: '确认到账后自动展示',
  saved: '成功写入浏览器存储', shared: '系统分享接口成功返回',
  qr: '图片加载成功', ready: '按原出签时间', pending: '已点击支付，尚未到账', unpaid: '尚未点击支付',
};
const icons: Partial<Record<Key, typeof Users>> = {
  visits: Users, owners: Users, draws: ScrollText, clicked: MousePointerClick, ready: FileCheck2, revenue: Wallet,
  lineClicks: MessagesSquare, error: CircleAlert, conversion: Percent, lineRate: Percent, completion: Percent,
  offers: Eye, returnOffers: Undo2, paidOffers: CircleCheck,
};
export function Cards({keys, values}: {keys: Key[]; values: Metrics}) {
  return <div className="lot-cards lot:grid lot:gap-4">
    {keys.map((key, i) => {
      const Icon = icons[key] || ChartNoAxesCombined;
      return <section key={key} className="lot-box lot:relative">
        <div className="lot:font-medium lot-card-label">{labels[key]}</div>
        <span className="lot-symbol" style={{color: colors[i], background: colors[i] + '13'}}><Icon size={18}/></span>
        <strong className="lot:block lot:my-1">{fmt(key, values[key])}</strong>
        <div className="lot-hint">{hints[key] || '所选日期合计'}</div>
      </section>;
    })}
  </div>;
}

export function Panel({title, aside, children}: {title: string; aside?: ReactNode; children: ReactNode}) {
  return <section className="lot-box">
    <div className="lot-head lot:flex lot:justify-between lot:items-center lot:flex-wrap lot:gap-2">
      <h3>{title}</h3>{aside}
    </div>
    {children}
  </section>;
}

export function Empty({children}: {children: ReactNode}) {
  return <div className="lot-empty lot:flex lot:items-center lot:justify-center lot:gap-2">
    <BarChart3 size={16}/>{children}
  </div>;
}

export function Trend({periods, choices}: {periods: Bucket[]; choices: Key[]}) {
  const [metric, setMetric] = useState(choices[0]);
  const [cursor, setCursor] = useState<number | null>(null);
  const pick = metric === 'revenue' || metric.endsWith('Rate') || ['completion', 'conversion'].includes(metric);
  const values = periods.map(row => row[metric]);
  const high = Math.max(...values.map(n => n || 0));
  const scale = pick && metric !== 'revenue' ? 1 : Math.max(4, Math.ceil(high / 4) * 4);
  const at = Math.min(cursor ?? periods.length - 1, periods.length - 1);
  const x = (i: number) => periods.length === 1 ? 300 : (600 * i / (periods.length - 1));
  const y = (n: number) => 160 * (1 - n / scale);
  const line = values.map((n, i) => n == null ? '' :
    (values[i - 1] == null ? 'M' : 'L') + x(i) + ',' + y(n)).join(' ');
  return <Panel title="变化趋势" aside={<select value={metric} aria-label="趋势指标" onChange={e => setMetric(e.target.value as Key)}>
    {choices.map(k => <option key={k} value={k}>{labels[k]}</option>)}
  </select>}>
    <div className="lot-readout lot:flex lot:justify-between lot:flex-wrap lot:gap-1">
      <span>{interval(periods[at])}</span><b>{labels[metric]}　{fmt(metric, values[at])}</b>
    </div>
    <div className="lot-plot" tabIndex={0} role="slider" aria-label={labels[metric] + '趋势'}
      aria-valuemin={1} aria-valuemax={periods.length} aria-valuenow={at + 1}
      aria-valuetext={interval(periods[at]) + ' ' + fmt(metric, values[at])}
      onKeyDown={e => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault();
          setCursor(Math.max(0, Math.min(at + (e.key === 'ArrowRight' ? 1 : -1), periods.length - 1)));
        }
      }}
      onPointerMove={e => {
        const bounds = e.currentTarget.getBoundingClientRect();
        setCursor(Math.max(0, Math.min(periods.length - 1, Math.round((e.clientX - bounds.left) / bounds.width * (periods.length - 1)))));
      }} onPointerLeave={() => setCursor(null)}>
      {[0,1,2,3,4].map(i => <div key={i} className="lot-rule" style={{top: i * 25 + '%'}}>
        <span>{fmt(metric, scale * (4 - i) / 4)}</span>
      </div>)}
      <svg viewBox="0 0 600 160" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="lot-area" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#7767ed" stopOpacity=".22"/><stop offset="100%" stopColor="#7767ed" stopOpacity=".015"/>
        </linearGradient></defs>
        {!values.includes(null) && periods.length > 1 && <path d={line + ' L600,160 L0,160 Z'} fill="url(#lot-area)"/>}
        <path d={line} fill="none" stroke={colors[0]} strokeWidth="2.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round"/>
        <line x1={x(at)} x2={x(at)} y1="0" y2="160" stroke="#9f94eb" strokeDasharray="4 4"/>
      </svg>
      {values.map((n,i) => n != null && (i === at || periods.length <= 14 || (values[i-1] == null && values[i+1] == null)) &&
        <span key={i} className={'lot-dot' + (i === at ? ' is-current' : '')} style={{left: x(i) / 6 + '%', top: y(n) / 1.6 + '%'}}/>)}
      {values.every(n => n == null) && <div className="lot-quiet">本期暂无{labels[metric]}数据</div>}
      <div className="lot-axis lot:flex lot:justify-between">
        {[...new Set([0, Math.floor((periods.length - 1)/2), periods.length-1])].map(i =>
          <span key={i}>{periods[i].start.slice(5)}</span>)}
      </div>
    </div>
  </Panel>;
}

type Bar = {name: string; value: number};
export function ranks(groups: Split[], key: Key): Bar[] {
  return groups.map(row => ({name: row.name, value: row[key] || 0})).sort((a,b) => b.value - a.value);
}
export function Bars({title, rows, funnel=false, note}: {title: string; rows: Bar[]; funnel?: boolean; note: string}) {
  const max = Math.max(1,...rows.map(r => r.value));
  return <Panel title={title} aside={<span className="lot-hint">{note}</span>}>
    {rows.length === 0 ? <Empty>所选范围内暂无记录</Empty> :
      <div className="lot-bars lot:grid lot:gap-4">
        {rows.slice(0,6).map(({name,value},i) => {
          const last = rows[i-1]?.value;
          return <div key={name}>
            <div className="lot:flex lot:items-center lot:justify-between lot:gap-3">
              <span className="lot:truncate" title={name}>{name}</span>
              <div className="lot:flex lot:items-center lot:gap-3">
                <b>{fmt('',value)}</b>{funnel && <span className="lot-hint">{last ? ratio(value / last) : '—'}</span>}
              </div>
            </div>
            <div className="lot-track"><div style={{width: 100 * value / max + '%',backgroundColor: colors[i % colors.length]}}/></div>
          </div>;
        })}
      </div>}
  </Panel>;
}
