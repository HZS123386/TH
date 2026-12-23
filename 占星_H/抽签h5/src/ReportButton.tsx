import { ArrowRight, RefreshCw, Wallet } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { Reading } from './fortune';
import { fieldsFor, type ReportKey } from './report';
import { RitualIcon } from './RitualIcon';
import type { Generation } from './useReport';
import type { usePayment } from './usePayment';
import { price } from './payment';
import { useLanguage } from './Language';
import { lotLabel, lotTitle } from './localizedLot';
import { reportLabels } from './reportText';
import { WalletOptions } from './WalletOptions';

function progressLabels(reading: Reading, { language, text }: ReturnType<typeof useLanguage>) {
  const t = reportLabels(reading, language);
  const title = text('核对签题', 'ตรวจสอบชื่อใบเซียมซี', 'Checking the title');
  const verse = text('译写签诗', 'ถอดความกลอน', 'Translating the verse');
  const background = text('梳理来历', 'เรียบเรียงที่มา', 'Tracing the background');
  const steps: Record<ReportKey, string> = {
    thaiTitle: title, thaiVerse: verse, thaiStory: t.story, thaiLesson: t.insight, thaiBackground: background,
    englishTitle: title, englishVerse: verse, englishStory: t.story, englishLesson: t.insight, englishBackground: background,
    lead: t.poem, meaning: t.meaning, overall: t.overall, insight: t.insight, answer: t.question,
    work: t.work, money: t.money, love: t.love, study: t.study, friends: t.friends, health: t.health,
    favor: t.favor, avoid: t.avoid, action: t.action, closing: t.closing,
  };
  return steps;
}

function Progress({ reading, state, covered, cancel }: {
  reading: Reading;
  covered: boolean;
  state: Extract<Generation, { status: 'generating' }>;
  cancel: () => void;
}) {
  const locale = useLanguage();
  const { language, text } = locale;
  const steps = progressLabels(reading, locale);
  const { started, completed } = state;
  const panel = useRef<HTMLDivElement>(null);
  const [seconds, setSeconds] = useState(0);
  const fields = fieldsFor(state.input);
  const percent = Math.round(100 * (completed + 1) / (fields.length + 2));
  const stage = completed < 0 ? text('正在连接解签服务','กำลังเชื่อมต่อบริการ','Connecting…')
    : completed > fields.length ? text('解签已完成','คำทำนายพร้อมแล้ว','Your reading is ready')
    : completed === fields.length ? text('正在核对完整性','กำลังตรวจสอบความครบถ้วน','Checking the full reading')
    : text('正在整理 · ','กำลังเรียบเรียง · ','Preparing · ') + steps[fields[completed]];

  useEffect(() => {
    const id = window.setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 1000);
    return () => window.clearInterval(id);
  }, [started]);

  useEffect(() => {
    if (covered) return;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
  }, [covered]);

  return (
    <div data-page="generating_full" className="report-progress rounded-xl px-4 pt-5 text-center outline-none sm:px-7" tabIndex={-1} ref={panel}>
      <p className="mb-4 text-xs tracking-wider text-[#ebc477]">{text('已支付 · 完整解签','ชำระแล้ว · คำทำนายฉบับเต็ม','Paid · Full reading')}</p>
      <span className="report-medallion mx-auto grid place-items-center" aria-hidden="true">
        <RitualIcon name="brush" size={24} />
      </span>
      <p className="mt-4 text-base font-medium tracking-wider text-[#fce3b8]" role="status">{stage}</p>
      <div className="mt-3 flex items-center justify-between gap-2 text-xs text-[#d6b594]">
        <span>{lotLabel(reading.lot.number, language)} · {lotTitle(reading.lot, language)}</span>
        <span className="shrink-0 tabular-nums">{seconds} {text('秒', 'วินาที', 's')}　<strong className="text-sm text-[#f7ca78]">{percent}%</strong></span>
      </div>
      <div className="progress-track mt-2 overflow-hidden rounded-full" role="progressbar"
        aria-label={text('解签生成进度','ความคืบหน้าของคำทำนาย','Reading progress')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <span style={{ width: percent + '%' }} />
      </div>
      <button data-track="hide_progress" type="button" className="min-h-11 px-3 text-xs text-[#cfad92] underline-offset-4 hover:underline" onClick={cancel}>
        {text('收起进度，后台继续生成','ซ่อนความคืบหน้า ระบบจะทำงานต่อ','Hide progress and keep preparing')}
      </button>
    </div>
  );
}

export function ReportButton({ reading, generation, disabled }: {
  reading: Reading;
  generation: ReturnType<typeof usePayment>;
  disabled: boolean;
}) {
  const { state, phase, order, notice, busy, check, prepare, pay, stopWaiting, wallet } = generation;
  const { text } = useLanguage();
  const errors = {
    unavailable: text('暂时无法连接解签服务，请稍后重试。','เชื่อมต่อไม่ได้ โปรดลองอีกครั้งภายหลัง ','Unable to connect. Please try again later. '),
    incomplete: text('本次解签未能写完，请重新生成。','คำทำนายยังไม่ครบ โปรดลองอีกครั้ง ','Your reading is incomplete. Please try again. '),
    timeout: text('解签用时过长，请检查网络后重试。','ใช้เวลานานเกินไป โปรดตรวจสอบอินเทอร์เน็ตแล้วลองใหม่ ','This took too long. Check your connection and try again. '),
    busy: text('当前解签请求较多，请稍后再试。','มีผู้ใช้งานจำนวนมาก โปรดลองใหม่ในอีกสักครู่ ','The service is busy. Please try again shortly. '),
  };
  const checking = text('正在核对付款…','กำลังตรวจสอบยอด…','Checking payment…');
  const error = state.status === 'error';
  const paid = order?.status === 'paid';
  const pending = phase === 'opening' || order?.status === 'pending';
  const retryOrder = !order && phase === 'failed';
  const label = phase === 'opening' ? text('正在打开 TrueMoney…','กำลังเปิด TrueMoney…','Opening TrueMoney…') : phase === 'checking' ? checking
    : retryOrder ? text('重新准备订单','ลองเตรียมคำสั่งซื้ออีกครั้ง','Retry order') : !order ? text('正在准备订单…','กำลังเตรียมคำสั่งซื้อ…','Preparing order…')
    : paid ? (error ? text('重新生成解签','ลองสร้างคำทำนายอีกครั้ง','Retry reading') : text('查看完整解签','อ่านคำทำนายฉบับเต็ม','View full reading'))
    : (pending ? text('继续支付 ', 'ชำระต่อ ', 'Resume payment ') : text('支付 ', 'ชำระ ', 'Pay ')) + price(order.amount) + text(' · 完整解签',' · คำทำนายฉบับเต็ม',' · Full reading');
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (pending && phase !== 'opening' && !generation.reviewing) panel.current?.scrollIntoView({ block: 'center' });
  }, [pending, phase === 'opening', generation.reviewing]);
  if (phase === 'reviewing' || phase === 'reviewError') {
    return <div className="mt-5 text-center text-sm leading-6 text-[#efc784]">
      <p role="status">{phase === 'reviewing' ? text('正在核对原订单…','กำลังตรวจสอบคำสั่งซื้อเดิม…','Checking the original order…') : notice}</p>
      {phase === 'reviewError' && <button type="button" data-track="check_payment" className="min-h-11 underline underline-offset-4"
        disabled={disabled} onClick={() => void check('review')}>{text('重新查询原订单','ตรวจสอบอีกครั้ง','Check order again')}</button>}
    </div>;
  }
  return (
    <div className="report-start mt-5" ref={panel}>
      {state.status === 'generating' ? (
        <Progress reading={reading} state={state} covered={generation.lineOpen} cancel={stopWaiting} />
      ) : (
        <>
          {error && <p role="alert" className="mb-3 text-center text-sm leading-6 text-[#f6bc97]">{errors[state.code]}{text('已支付，无需再次付款。','ชำระแล้ว ไม่ต้องชำระซ้ำ','Already paid. Do not pay again.')}</p>}
          {wallet && order && !busy && !disabled ? (
            <WalletOptions key={order.id} target={wallet} amount={order.amount} beginWallet={generation.beginWallet}
              help={generation.walletHelp} needsTap={generation.needsTap} wechat={generation.wechat} onCopy={generation.copying} />
          ) : (
            <button type="button" id="view-report" className="report-trigger flex w-full items-center justify-center gap-2.5 rounded-[10px]"
              data-track={retryOrder ? 'retry_order' : !paid ? (pending ? 'resume_payment' : 'open_payment') : error ? 'retry_generation' : 'view_report'}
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
              <span className="block text-[#eeca85]">{paid ? text('已支付','ชำระแล้ว','Paid') : pending ? text('待支付','รอชำระเงิน','Payment pending') : text('未支付','ยังไม่ชำระ','Unpaid')} · TrueMoney</span>
              {paid && text('此签已解锁，无需重复支付。','ปลดล็อกแล้ว ไม่ต้องชำระซ้ำ','Unlocked. No further payment is needed.')}
            </p>
          )}
          {order && !paid && (pending || phase === 'failed') &&
            <button data-track="check_payment" type="button" className="mx-auto block min-h-11 text-sm text-[#edc077] underline underline-offset-4"
              disabled={busy || disabled} onClick={() => void check('manual')}>{phase === 'checking' ? checking : text('查询支付状态','ตรวจสอบสถานะการชำระเงิน','Check payment status')}</button>}
        </>
      )}
    </div>
  );
}
