import { BookOpen, LockKeyhole, MessageCircle, Sparkle, X } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createPortal } from 'react-dom';
import lineQr from '../assets/line-contact.jpg';
import { useCardView } from '../useCardView';
import { track, trackPayment, trackUi } from '../campaign';
import type { Language } from '../language';
import { checkReportPayment, deliveryCopy, prepareReportPayment, startReportPayment,
  type ReportPaymentOffer } from '../reportService';
import { readEntry, saveEntry } from '../session';
import { LineFriendLink } from './LineFriendLink';

const copy = {
  'zh-CN': {
    unlock: '解锁完整星盘报告',
    pay: (price: string) => `用 TrueMoney 支付 ${price}`,
    delivery: '付款后自动生成完整报告，直接在这里阅读。',
    preparing: '正在打开 TrueMoney…', checking: '正在查询付款结果…', check: '查询付款状态',
    unconfirmed: '暂未查到付款。若你已付款，可再次查询。',
    startError: '暂时无法打开 TrueMoney 收银台，请重试。', checkError: '暂时无法查询付款状态，请稍后重试。',
    later: '稍后支付', close: '关闭', leave: '继续离开',
    exitTitle: '想知道你的星盘还说了什么？',
    exitText: '先加 LUNAMU 的 LINE 好友吧。想了解完整报告里关于感情和关系的解读，可以先来问我们，准备好了再继续付款。',
    addLine: '添加 LINE 好友', showLineQr: '查看 LINE 二维码',
    askTitle: '这段关系，下一步怎么走？',
    askText: '该主动联系，还是再等等？把报告里让你在意的那一段发到 LINE，和我们聊聊你的疑问。',
    helpTitle: '需要帮忙查一下报告进度吗？',
    helpText: '添加 LINE 好友，把下方领取码发给我们，我们会帮你查询。',
    pdfHint: '想保存 PDF？把下方领取码发给我们。',
    codeLabel: '领取码',
    paidScan: '用 LINE 扫码，或点击下方按钮', friendQr: 'LUNAMU 的 LINE 好友二维码',
  },
  th: {
    unlock: 'ปลดล็อกรายงานดวงฉบับเต็ม',
    pay: (price: string) => `ชำระ ${price} ผ่าน TrueMoney`,
    delivery: 'หลังชำระเงิน ระบบจะจัดทำรายงานฉบับเต็มให้คุณอ่านได้ที่นี่',
    preparing: 'กำลังเปิด TrueMoney…', checking: 'กำลังตรวจสอบการชำระเงิน…', check: 'ตรวจสอบการชำระเงิน',
    unconfirmed: 'ยังไม่พบยอดชำระ หากชำระแล้วสามารถตรวจสอบอีกครั้งได้',
    startError: 'ยังเปิดหน้าชำระเงิน TrueMoney ไม่ได้ กรุณาลองอีกครั้ง', checkError: 'ยังตรวจสอบสถานะการชำระเงินไม่ได้ กรุณาลองอีกครั้งในภายหลัง',
    later: 'ชำระภายหลัง', close: 'ปิด', leave: 'ออกจากหน้านี้',
    exitTitle: 'อยากรู้ไหมว่าดวงของคุณบอกอะไรอีก?',
    exitText: 'เพิ่มเพื่อน LUNAMU ใน LINE ไว้ก่อน ถ้าอยากรู้ว่ารายงานฉบับเต็มบอกอะไรเรื่องความรักและความสัมพันธ์ ทักมาถามเราได้ แล้วค่อยกลับมาชำระเมื่อพร้อม',
    addLine: 'เพิ่มเพื่อนใน LINE', showLineQr: 'ดูคิวอาร์โค้ด LINE',
    askTitle: 'ความสัมพันธ์นี้ควรไปต่อยังไงดี?',
    askText: 'ควรทักไปก่อนหรือรออีกนิด? ส่งส่วนที่คุณสงสัยในรายงานมาคุยกับเราทาง LINE ได้เลย',
    helpTitle: 'ให้เราช่วยเช็กสถานะรายงานไหม?',
    helpText: 'เพิ่มเพื่อนใน LINE แล้วส่งรหัสด้านล่างมาให้เราช่วยเช็กได้เลย',
    pdfHint: 'ส่งรหัสด้านล่างทาง LINE เพื่อรับไฟล์ PDF',
    codeLabel: 'รหัสรับรายงาน',
    paidScan: 'สแกนด้วย LINE หรือแตะปุ่มด้านล่าง',
    friendQr: 'คิวอาร์โค้ดเพิ่มเพื่อน LUNAMU ใน LINE',
  },
};

export const paymentReturnCopy = {
  'zh-CN': { loading: '正在恢复你的报告…', unavailable: '暂时无法恢复这份报告，请用打开付款页时的浏览器再试。', retry: '重新加载' },
  th: { loading: 'กำลังเปิดรายงานของคุณ…', unavailable: 'ยังเปิดรายงานนี้ไม่ได้ โปรดลองใหม่ในเบราว์เซอร์ที่ใช้เปิดหน้าชำระเงิน', retry: 'โหลดอีกครั้ง' },
};

type Phase = 'idle' | 'starting' | 'opening' | 'checking' | 'unconfirmed' | 'startError' | 'checkError';
type Attempt = 'started' | 'offered';
export const paymentAttemptKey = 'lunamu-payment-attempt';
type SavedAttempt = { id: string; state: Attempt };

export type ReportPaymentHandle = { offerOnExit: (leave: () => void) => boolean };

type Props = { language: Language; reportId: string; offer: ReportPaymentOffer; onPaid: (id: string, claim: string) => void; returning?: boolean;
  children?: ReactNode };

export const ReportPayment = forwardRef<ReportPaymentHandle, Props>(function ReportPayment(
  { language, reportId, offer, onPaid, returning = false, children }, ref,
) {
  const labels = copy[language];
  const [phase, setPhase] = useState<Phase>('idle');
  const [lineOpen, setLineOpen] = useState(false);
  const [saved] = useState(() => readEntry<SavedAttempt>(paymentAttemptKey));
  const attempt = useRef<Attempt | undefined>(saved?.id === reportId ? saved.state : undefined);
  const operation = useRef<AbortController>();
  const preparation = useRef<Promise<void>>();
  const launching = useRef(false);
  const awaitingReturn = useRef(false);
  const deferredExit = useRef<() => void>();
  const card = useCardView<HTMLElement>('paywall_seen');
  const paywall = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cardTitleId = useId();
  const titleId = useId();
  const descriptionId = useId();

  // Mounting the free report is the first point at which an order may be created.
  useLayoutEffect(() => {
    if (!offer.prepare || returning || attempt.current) return;
    const controller = new AbortController();
    function prepare() {
      if (controller.signal.aborted || document.hidden) return;
      document.removeEventListener('visibilitychange', prepare);
      if (attempt.current || preparation.current) return;
      const pending = prepareReportPayment(reportId, language, controller.signal).catch(() => undefined);
      preparation.current = pending;
      void pending.then(() => {
        if (preparation.current === pending) preparation.current = undefined;
      });
    }
    if (document.hidden) document.addEventListener('visibilitychange', prepare);
    else queueMicrotask(prepare);
    return () => {
      controller.abort();
      document.removeEventListener('visibilitychange', prepare);
      preparation.current = undefined;
    };
  }, [reportId, language, offer.prepare, returning]);

  const remember = useCallback((state?: Attempt) => {
    attempt.current = state;
    saveEntry(paymentAttemptKey, state ? { id: reportId, state } : null);
  }, [reportId]);

  const openLineOffer = useCallback((leave?: () => void) => {
    deferredExit.current = leave;
    remember('offered');
    setLineOpen(true);
    trackUi('offer_seen');
    track('preview_report', 'line_qr_shown');
  }, [remember]);

  function stopOperation() {
    operation.current?.abort();
    operation.current = undefined;
    launching.current = false;
  }

  useImperativeHandle(ref, () => ({
    offerOnExit(leave) {
      if (attempt.current !== 'started') return false;
      openLineOffer(leave);
      if (phase === 'starting' || phase === 'opening') {
        stopOperation();
        awaitingReturn.current = false;
        setPhase('idle');
      }
      return true;
    },
  }), [openLineOffer, phase]);

  const finish = useCallback((code: string) => {
    awaitingReturn.current = false;
    deferredExit.current = undefined;
    remember();
    setLineOpen(false);
    onPaid(reportId, code);
  }, [remember, onPaid, reportId]);

  const verify = useCallback(async (showOffer = false, showProgress = true) => {
    if (operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    if (showProgress) setPhase('checking');
    try {
      const result = await checkReportPayment(reportId, language, controller.signal);
      if (controller.signal.aborted) return;
      if (result.paid && result.claim_code) finish(result.claim_code);
      else {
        if (showProgress) trackUi('payment_unconfirmed');
        setPhase('unconfirmed');
        if (showOffer && attempt.current !== 'offered') openLineOffer();
      }
    } catch {
      if (!controller.signal.aborted && showProgress) { setPhase('checkError'); trackUi('payment_check_failed'); }
    } finally {
      if (operation.current === controller) operation.current = undefined;
    }
  }, [finish, language, openLineOffer, reportId]);

  async function pay() {
    if (awaitingReturn.current || launching.current) return;
    stopOperation();
    const controller = new AbortController();
    operation.current = controller;
    launching.current = true;
    remember('started');
    trackPayment(reportId, 'open_payment');
    setLineOpen(false);
    setPhase('starting');
    try {
      if (preparation.current) await preparation.current;
      if (controller.signal.aborted) return;
      const result = await startReportPayment(reportId, language, controller.signal);
      if (controller.signal.aborted) return;
      if (result.paid && result.claim_code) { finish(result.claim_code); return; }
      if (result.redirect_url) {
        const target = new URL(result.redirect_url);
        if (target.protocol !== 'https:' || target.username || target.password) throw Error('wallet_link');
        awaitingReturn.current = true;
        setPhase('opening');
        trackPayment(reportId, 'open_cashier');
        location.assign(target.href);
        return;
      }
    } catch {
      if (!controller.signal.aborted) {
        awaitingReturn.current = false;
        setPhase('startError');
        trackPayment(reportId, 'cashier_failed');
      }
      return;
    } finally {
      if (operation.current === controller) {
        operation.current = undefined;
        launching.current = false;
      }
    }
    void verify();
  }

  useEffect(() => () => {
    stopOperation();
  }, []);

  useEffect(() => {
    let hidden = false;
    let active = true;
    let initial = returning || !!attempt.current;
    function restore() {
      if (!active || document.visibilityState === 'hidden') return;
      if (initial || (awaitingReturn.current && hidden)) {
        if (!initial || !returning) trackUi('wallet_return');
        initial = false;
        awaitingReturn.current = false;
        hidden = false;
        void verify(true);
      }
    }
    function onVisibility() {
      if (document.visibilityState === 'hidden') hidden = true;
      else restore();
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) { hidden = true; restore(); }
    }
    const onPageHide = () => { hidden = true; };
    void Promise.resolve().then(restore);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, [returning, verify]);

  useEffect(() => {
    if (phase !== 'unconfirmed') return;
    let remaining = 4;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible' || operation.current) return;
      void verify(false, false);
      if (--remaining === 0) window.clearInterval(timer);
    }, 5000);
    return () => window.clearInterval(timer);
  }, [phase, verify]);

  useEffect(() => {
    if (!lineOpen) return;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.focus();
    return () => { if (previous?.isConnected) previous.focus({ preventScroll: true }); };
  }, [lineOpen]);

  useEffect(() => {
    if (!returning) return;
    heading.current?.focus({ preventScroll: true });
    paywall.current?.scrollIntoView({ block: 'center' });
  }, [returning]);

  function dismissOffer() {
    trackUi('offer_dismiss');
    deferredExit.current = undefined;
    setLineOpen(false);
  }

  const opening = phase === 'starting' || phase === 'opening';
  return <>
    <div ref={paywall} className="report-preview-gate report-preview-gate--checkout">
      {children ?? <div aria-hidden="true" className="report-full-content space-y-5 px-4 py-5">
        <div className="h-5 w-2/5 rounded-full bg-cream/35" />
        <div className="h-3 w-4/5 rounded-full bg-mist/30" />
        <div className="h-3 w-3/5 rounded-full bg-mist/30" />
        <div className="h-5 w-1/3 rounded-full bg-gold/30" />
        <div className="h-3 w-3/4 rounded-full bg-mist/30" />
      </div>}
      <section ref={card} aria-labelledby={cardTitleId}
        className="relative z-10 mx-auto flex w-full max-w-sm flex-col items-center gap-3 rounded-2xl border border-gold/25 bg-ink/95 p-5 text-center text-cream shadow-xl sm:p-6">
          <span className="grid size-10 place-items-center rounded-full border border-gold/25 bg-gold/10 text-gold" aria-hidden="true">
            <LockKeyhole size={19} />
          </span>
          <h2 id={cardTitleId} ref={heading} tabIndex={-1} className="text-xl font-bold text-cream">{labels.unlock}</h2>
          <p className="text-sm leading-relaxed text-mist">{labels.delivery}</p>
          <button type="button" className="button button--primary w-full" onClick={() => void pay()} disabled={opening || phase === 'checking'}>
            <BookOpen size={18} aria-hidden="true" />{opening ? labels.preparing : labels.pay(offer.price)}
          </button>
          {phase === 'checking' && <p className="text-sm text-mist" role="status">{labels.checking}</p>}
          {(phase === 'unconfirmed' || phase === 'startError' || phase === 'checkError') && <div className="text-sm text-mist">
            <p role="status">{labels[phase]}</p>
            <div className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-gold">
              <button data-btn="check_payment" type="button" className="underline" onClick={() => void verify()}>{labels.check}</button>
              {phase === 'unconfirmed' && <button data-btn="offer_manual" type="button" className="underline" aria-haspopup="dialog"
                onClick={() => openLineOffer()}>{labels.showLineQr}</button>}
            </div>
          </div>}
          {opening && <button data-btn="pay_later" type="button" className="text-sm text-mist underline" onClick={() => {
            stopOperation();
            awaitingReturn.current = false;
            setPhase('idle');
            openLineOffer();
          }}>{labels.later}</button>}
      </section>
    </div>
    {lineOpen && createPortal(
      <div className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-black/75 p-4" onClick={dismissOffer}>
        <div className="relative w-full max-w-sm rounded-2xl border border-white/20 bg-ink p-5 text-center text-cream shadow-2xl sm:p-6"
          ref={dialog} role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descriptionId} tabIndex={-1}
          onClick={(event) => event.stopPropagation()} onKeyDown={(event) => {
            if (event.key === 'Escape') dismissOffer();
            if (event.key !== 'Tab') return;
            const elements = event.currentTarget.querySelectorAll<HTMLElement>('button, a[href]');
            const edge = event.shiftKey ? elements[0] : elements[elements.length - 1];
            if (document.activeElement === edge || document.activeElement === event.currentTarget) {
              event.preventDefault();
              (event.shiftKey ? elements[elements.length - 1] : elements[0])?.focus();
            }
          }}>
          <button data-btn="offer_close" type="button" className="absolute end-2 top-2 grid size-10 place-items-center rounded-full text-mist hover:bg-white/10"
            aria-label={labels.close} onClick={dismissOffer}><X size={18} aria-hidden="true" /></button>
          <h2 id={titleId} className="mt-2 px-7 text-lg font-bold leading-snug text-gold sm:text-xl">{labels.exitTitle}</h2>
          <p id={descriptionId} className="mt-2 text-sm leading-relaxed text-mist">{labels.exitText}</p>
          <LineFriendLink qr page="preview_report" className="mx-auto my-4 block size-36 rounded-lg">
            <img src={lineQr} width="232" height="232" alt={labels.friendQr} className="size-full rounded-lg bg-white" />
          </LineFriendLink>
          <LineFriendLink page="preview_report" className="button button--primary w-full">
            <MessageCircle size={18} aria-hidden="true" />{labels.addLine}
          </LineFriendLink>
          {deferredExit.current && <button data-btn="offer_leave" type="button" className="mt-3 text-sm text-mist underline" onClick={() => {
            const leave = deferredExit.current;
            dismissOffer();
            leave?.();
          }}>{labels.leave}</button>}
        </div>
      </div>, document.body)}
  </>;
});

export function PaidLineContact({ language, reportId, claim, help = false }: {
  language: Language; reportId: string; claim: string; help?: boolean;
}) {
  const labels = copy[language];
  const delivery = deliveryCopy[language];
  const titleId = useId();
  const [status, setStatus] = useState<'copy' | 'copied' | 'select'>('copy');
  const contactPage = help ? 'generating_full' : 'full_report';
  const card = useCardView<HTMLElement>('line_card_seen');
  async function copyClaim() {
    try { await navigator.clipboard.writeText(claim); setStatus('copied'); trackUi('code_copied'); }
    catch { setStatus('select'); trackUi('code_copy_failed'); }
  }
  return <section ref={card} aria-labelledby={titleId} className="mx-auto grid w-full max-w-lg justify-items-center rounded-3xl border border-gold/25 bg-linear-to-b from-[#32203f] to-ink px-5 py-6 text-center text-cream sm:px-8 sm:py-8">
    <div className="mb-3 flex items-center gap-3 text-gold" aria-hidden="true">
      <span className="h-px w-14 bg-linear-to-r from-transparent to-gold/60" />
      <Sparkle size={18} fill="currentColor" />
      <span className="h-px w-14 bg-linear-to-l from-transparent to-gold/60" />
    </div>
    <h2 id={titleId} className="text-balance text-xl font-bold leading-snug sm:text-2xl">{help ? labels.helpTitle : labels.askTitle}</h2>
    <p className="mt-2 max-w-sm text-pretty text-[.95rem] leading-relaxed text-mist">{help ? labels.helpText : labels.askText}</p>
    <figure className="my-5 grid justify-items-center gap-3">
      <LineFriendLink qr page={contactPage} reportId={reportId} className="block size-40 rounded-xl sm:size-44">
        <img src={lineQr} width="232" height="232" alt={labels.friendQr} className="size-full rounded-xl bg-white p-1" />
      </LineFriendLink>
      <figcaption className="text-sm text-mist">{labels.paidScan}</figcaption>
    </figure>
    <LineFriendLink page={contactPage} reportId={reportId} className="button button--primary w-full max-w-sm">
      <MessageCircle size={19} aria-hidden="true" />{labels.addLine}
    </LineFriendLink>
    <div className="mt-5 w-full border-t border-white/10 pt-4 text-sm text-mist">
      {!help && <p className="mb-2">{labels.pdfHint}</p>}
      <div className="flex flex-wrap items-center justify-center gap-x-3 gap-y-1">
        <span>{labels.codeLabel}</span><strong className="select-all font-display text-xl tracking-wider text-gold">{claim}</strong>
        <button data-btn="copy_code" type="button" className="min-h-10 rounded-full border border-white/20 px-4 text-cream hover:bg-white/10" onClick={copyClaim} aria-live="polite">{delivery[status]}</button>
      </div>
    </div>
  </section>;
}
