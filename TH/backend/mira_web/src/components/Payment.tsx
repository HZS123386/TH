import { lineUrl } from '../../app.config.json'
import { words, type Copy, type Language } from '../content'
import { restored, selectedCards } from '../services/payment'
import type { FullReport } from '../services/reading'
import type { Payment } from '../services/usePayment'
import { PaidComposer, PaidMessages } from './Conversation'
import { track, useDisplay } from '../services/activity'

export function PaymentStatus({ payment, t, stalled, compact }: { payment: Payment; t: Copy; stalled?: boolean; compact?: boolean }) {
  const { busy, status, problem, canCheck, options, canPay } = payment
  const state = status?.state
  const review = payment.legacyWallet || state === 'review' || !!status?.switch_block_reason || status?.wallet_state === 'check_only'
  const manual = ['manual_review', 'refund_review'].includes(status?.report_resolution ?? '') || !!status?.report_error
  const failed = state === 'paid_report_failed'
  const progress = status?.card_progress
  const nextCard = progress?.card_previews.findIndex((_, i) => !progress.cards[i]) ?? -1
  const waiting = !progress ? t.paidWaiting : nextCard < 0
    ? t.writingSummary : t.writingCard(nextCard + 1, progress.card_previews.length)
  const missing = restored && !restored.saved && (!canCheck || state === 'none')
  const message = busy === 'start' ? t.launch : busy === 'check' ? t.checking
    : payment.retrySeconds && !state?.startsWith('paid') ? t.paymentRateLimit(payment.retrySeconds)
    : problem ? t[problem] : missing ? t.lostOrder
    : status?.report_resolution === 'delayed' ? t.paidDelayed
    : state === 'paid_generating' || busy === 'retry' ? waiting
    : failed ? (manual ? t.invalidReport : t.paidFailed)
    : review ? t.review : stalled ? t.walletStayed : state === 'pending' ? t.pendingPay : state === 'creating' ? t.creating
    : state === 'retryable' || state === 'none' ? t.launchFailed
    : canCheck ? t.checking : options === undefined ? t.loadPayment : !canPay ? t.reportUnavailable : ''
  const showSupport = review || failed || missing || problem === 'invalidReport' || problem === 'checkFailed'
  if (compact) {
    if (busy === 'check' || busy === 'start' || (!showSupport && state !== 'paid_generating')) return null
    return <p role="status" className="text-sm">{message}</p>
  }
  return (
    <div className="mn-checkout-actions grid gap-2 text-sm">
      <div role="status" aria-atomic="true">
        {message && <p>{message}</p>}
        {status?.order_reference && <p className="mt-1 break-all">{t.order}　{status.order_reference}</p>}
      </div>
      {canCheck && state !== 'paid' && busy !== 'start' && (
        <button className="mn-secondary min-h-11" data-action="check-payment" disabled={!!busy}
          onClick={() => payment.check('manual')}>{progress ? t.refreshReport : t.check}</button>
      )}
      {failed && !manual && (
        <button className="mn-primary min-h-11" data-action="retry-paid-report" disabled={!!busy}
          onClick={() => payment.check('retry')}>{t.retryReport}</button>
      )}
      {options === null && !state?.startsWith('paid') && (
        <button className="mn-secondary min-h-11" data-action="reload-payment" disabled={!!payment.retrySeconds} onClick={payment.loadOptions}>{t.reloadPayment}</button>
      )}
      {showSupport && (
        <a className="grid min-h-11 place-items-center underline" data-action="line-support"
          href={lineUrl} target="_blank" rel="noopener noreferrer"
          onClick={() => track('line_link', payment.reportId, 'line-support')}>{t.support}</a>
      )}
    </div>
  )
}

export function ReportBody({ report }: { report: FullReport }) {
  const { guidance } = report
  const zh = report.language === 'zh'
  const closing = report.report_style === 'mira_three_paragraphs' ? guidance?.farewell.split(/\r?\n/) : undefined
  const stages = zh ? ['前期', '中期', '后期'] : ['ช่วงแรก', 'ช่วงถัดมา', 'ช่วงท้าย']
  const days = zh ? ['第 1 天', '第 2～3 天', '第 4～6 天', '第 7 天'] : ['วันที่ 1', 'วันที่ 2–3', 'วันที่ 4–6', 'วันที่ 7']
  return (
    <div className="mn-branch-body grid gap-1.5 whitespace-pre-line">
      {closing && <h3 className="mt-3">{zh ? '总体判断' : 'ภาพรวมของคำตอบ'}</h3>}
      <p data-report-summary>{report.summary}</p>
      {guidance ? <>
        {closing && <h3 className="mt-3">{zh ? '综合分析' : 'ความเชื่อมโยงของไพ่'}</h3>}
        {report.synthesis.map((item, i) => <p key={i}>{item}</p>)}
        <h3 className="mt-3">{zh ? '阶段走势' : 'แนวโน้มแต่ละช่วง'}</h3>
        {guidance.stages.map((item, i) => <p key={i}><strong>{stages[i]}</strong> · {item}</p>)}
        <h3 className="mt-3">{zh ? '我该怎么做' : 'ฉันควรทำอย่างไรต่อ'}</h3>
      </> : <ul>{report.synthesis.map((item, i) => <li key={i}>{item}</li>)}</ul>}
      <p data-report-next-step>{report.next_step}</p>
      {guidance && <>
        <h3 className="mt-3">{zh ? '七天行动安排' : 'สิ่งที่ลองทำในเจ็ดวัน'}</h3>
        {guidance.week.map((item, i) => <p key={i}><strong>{days[i]}</strong> · {item}</p>)}
        {closing && <>
          <h3 className="mt-3">{zh ? '建议你做的 3 件事' : '3 สิ่งที่แนะนำให้ทำ'}</h3>
          <ol data-report-do className="m-0 grid list-decimal gap-1.5 pl-5">
            {closing.slice(0, 3).map((item, i) => <li key={i}>{item}</li>)}
          </ol>
          <h3 className="mt-3">{zh ? '不建议你做的 3 件事' : '3 สิ่งที่ควรเลี่ยง'}</h3>
          <ol data-report-avoid className="m-0 grid list-decimal gap-1.5 pl-5">
            {closing.slice(3, 6).map((item, i) => <li key={i}>{item}</li>)}
          </ol>
        </>}
        <h3 className="mt-3">{zh ? '米拉最后想对你说' : 'สิ่งที่มิราอยากฝากถึงคุณ'}</h3>
        <p>{closing ? closing[6] : guidance.farewell}</p>
        <p className="text-right">{zh ? '—— 米拉' : '— มิรา'}</p>
      </>}
    </div>
  )
}

// A wallet may return in a browser without the original chat. Only the verified receipt can supply the draw here.
export function WalletReturn({ payment, lang }: { payment: Payment; lang: Language }) {
  const { paid, chat } = payment
  const report = paid && (paid.reports[lang] ?? paid.reports[paid.language])
  const progress = payment.status?.card_progress
  const draw = paid?.original ?? payment.status?.report
  const visible = report ?? progress
  useDisplay('full_visible', report && draw ? restored?.id : undefined, paid?.recovered)
  const t = words[visible?.language ?? lang]
  return (
    <div className="mn-chat-shell grid min-h-0 grid-rows-[minmax(0,1fr)_auto]">
      <section className="mn-body grid min-h-0 content-start gap-4" lang={visible?.language ?? lang}>
        {visible && draw && (
          <>
            <p className="mn-question mn-ask-bubble" dir="auto">{draw.question}</p>
            <p className="mn-insight">{visible.headline}</p>
            {selectedCards(draw).cards.map(({ id, reversed }, i) => (
              <article className="mn-card-detail mn-answer-bubble grid gap-2" key={id}>
                <h3>{t[id]} · {t.orientation[Number(reversed)]}</h3>
                {(report?.guidance || progress?.cards[i]) && <h4 className="m-0">{visible.cards[i].keyword}</h4>}
                <p className="mn-card-part whitespace-pre-line">
                  {progress?.card_previews[i]}{visible.cards[i]?.interpretation}
                </p>
              </article>
            ))}
            {report && <section className="mn-branch grid gap-2"><h2>{t.fullTitle}</h2><ReportBody report={report} /></section>}
          </>
        )}
        {!report && <PaymentStatus payment={payment} t={t} />}
        <a className="mn-secondary grid min-h-11 place-items-center" data-action="new-draw" href="/tarot/mira/">{t.newDraw}</a>
        {chat.active && <PaidMessages chat={chat} t={words[lang]} />}
      </section>
      {chat.active && <div className="mn-input-dock sticky bottom-0 z-[2] grid gap-2">
        <PaidComposer chat={chat} t={words[lang]} lang={lang} />
      </div>}
    </div>
  )
}
