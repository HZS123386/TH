import { ArrowRight, RefreshCw, Wallet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Reading } from './fortune';
import { fieldsFor, type ReportKey } from './report';
import { RitualIcon } from './RitualIcon';
import type { Generation } from './useReport';
import type { usePayment } from './usePayment';
import { price } from './payment';

const steps: Record<ReportKey, string> = {
  thaiTitle: '核对签题', thaiVerse: '译写签诗', thaiStory: '整理典故', thaiLesson: '译写签意', thaiBackground: '梳理来历',
  lead: '细读签诗', meaning: '解读签意', overall: '解读整体运势', insight: '写下本签启示', answer: '回应你的所问',
  work: '梳理事业指引', money: '梳理财运指引', love: '梳理感情指引', study: '梳理学业指引',
  friends: '梳理人际指引', health: '梳理健康指引', favor: '写下近期所宜', avoid: '写下近期所忌',
  action: '整理行动建议', closing: '写下赠言',
};
const errors = {
  unavailable: '暂时无法连接解签服务，请稍后重试。',
  incomplete: '本次解签未能写完，请重新生成。',
  timeout: '解签用时过长，请检查网络后重试。',
  busy: '当前解签请求较多，请稍后再试。',
};

function Progress({ reading, state, cancel }: {
  reading: Reading;
  state: Extract<Generation, { status: 'generating' }>;
  cancel: () => void;
}) {
  const { started, completed } = state;
  const panel = useRef<HTMLDivElement>(null);
  const [seconds, setSeconds] = useState(0);
  const fields = fieldsFor(state.input);
  const percent = Math.round(100 * (completed + 1) / (fields.length + 2));
  const stage = completed < 0 ? '正在连接解签服务' : completed > fields.length ? '解签已完成'
    : completed === fields.length ? '正在核对完整性' : '正在' + steps[fields[completed]];

  useEffect(() => {
    const id = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    return () => window.clearInterval(id);
  }, [started]);

  return (
    <div data-page="generating_full" className="report-progress rounded-xl px-4 pt-5 text-center outline-none sm:px-7" tabIndex={-1} ref={panel}>
      <p className="mb-4 text-xs tracking-wider text-[#ebc477]">已支付 · 完整解签</p>
      <span className="report-medallion mx-auto grid place-items-center" aria-hidden="true">
        <RitualIcon name="brush" size={24} />
      </span>
      <p className="mt-4 text-base font-medium tracking-wider text-[#fce3b8]" role="status">{stage}</p>
      <div className="mt-3 flex items-center justify-between gap-2 text-xs text-[#d6b594]">
        <span>第 {reading.lot.number} 签　{reading.lot.title}</span>
        <span className="shrink-0 tabular-nums">{seconds} 秒　<strong className="text-sm text-[#f7ca78]">{percent}%</strong></span>
      </div>
      <div className="progress-track mt-2 overflow-hidden rounded-full" role="progressbar"
        aria-label="解签生成进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: percent + '%' }} />
      </div>
      <button data-track="hide_progress" type="button" className="min-h-11 px-3 text-xs text-[#cfad92] underline-offset-4 hover:underline" onClick={cancel}>
        收起进度，后台继续生成
      </button>
    </div>
  );
}

export function ReportButton({ reading, generation, disabled }: {
  reading: Reading;
  generation: ReturnType<typeof usePayment>;
  disabled: boolean;
}) {
  const { state, phase, order, notice, busy, check, prepare, pay, stopWaiting, walletLink } = generation;
  const error = state.status === 'error';
  const paid = order?.status === 'paid';
  const pending = phase === 'opening' || order?.status === 'pending';
  const retryOrder = !order && phase === 'failed';
  const label = phase === 'opening' ? '正在打开 TrueMoney…' : phase === 'checking' ? '正在核对付款…'
    : retryOrder ? '重新准备订单' : !order ? '正在准备订单…'
    : paid ? (error ? '重新生成解签' : '查看完整解签')
    : (pending ? '继续支付 ' : '支付 ') + price(order.amount) + ' · 完整解签';
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pending && phase !== 'opening' && !generation.reviewing) panel.current?.scrollIntoView({ block: 'center' });
  }, [pending, phase === 'opening', generation.reviewing]);
  if (phase === 'reviewing' || phase === 'reviewError') {
    return <div className="mt-5 text-center text-sm leading-6 text-[#efc784]">
      <p role="status">{phase === 'reviewing' ? '正在核对原订单…' : notice}</p>
      {phase === 'reviewError' && <button type="button" data-track="check_payment" className="min-h-11 underline underline-offset-4"
        disabled={disabled} onClick={() => void check('review')}>重新查询原订单</button>}
    </div>;
  }
  return (
    <div className="report-start mt-5" ref={panel}>
      {state.status === 'generating' ? (
        <Progress reading={reading} state={state} cancel={stopWaiting} />
      ) : (
        <>
          {error && <p role="alert" className="mb-3 text-center text-sm leading-6 text-[#f6bc97]">{errors[state.code]}已支付，无需再次付款。</p>}
          {walletLink && order && !busy && !disabled ? (
            <a data-track="reopen_wallet" id="view-report" href={walletLink} rel="noreferrer" aria-describedby="report-notice"
              onClick={generation.beginWallet}
              className="report-trigger flex w-full items-center justify-center gap-2.5 rounded-[10px]">
              <Wallet size={19} aria-hidden="true" /> 继续前往 TrueMoney · {price(order.amount)}
              <ArrowRight size={17} strokeWidth={1.6} aria-hidden="true" />
            </a>
          ) : (
            <button type="button" id="view-report" className="report-trigger flex w-full items-center justify-center gap-2.5 rounded-[10px]"
              data-track={retryOrder ? 'retry_order' : !paid ? 'open_payment' : error ? 'retry_generation' : 'view_report'}
              aria-describedby={order ? 'report-notice' : undefined} disabled={disabled || busy || (!order && !retryOrder)}
              onClick={() => retryOrder ? void prepare(reading) : void pay(reading)}>
              {error || retryOrder ? <RefreshCw size={18} aria-hidden="true" /> : paid ?
                <RitualIcon name="scroll" size={21} /> : <Wallet size={19} aria-hidden="true" />}
              {label}
              <ArrowRight size={17} strokeWidth={1.6} aria-hidden="true" />
            </button>
          )}
          {notice && <p role="status" className="mt-2 text-balance text-center text-sm leading-6 text-[#efc784]">{notice}</p>}
          {order && (
            <p id="report-notice" className="mt-2 text-balance text-center text-xs leading-5 text-[#c7a98b]">
              <span className="block text-[#eeca85]">{paid ? '已支付' : pending ? '待支付' : '未支付'} · TrueMoney</span>
              {paid && '此签已解锁，无需重复支付。'}
            </p>
          )}
          {order && !paid && (pending || phase === 'failed') &&
            <button data-track="check_payment" type="button" className="mx-auto block min-h-11 text-sm text-[#edc077] underline underline-offset-4"
              disabled={busy || disabled} onClick={() => void check('manual')}>{phase === 'checking' ? '正在核对付款…' : '查询支付状态'}</button>}
        </>
      )}
    </div>
  );
}
