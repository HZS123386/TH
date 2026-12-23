import { BookOpen, LockKeyhole, MessageCircle, Sparkle } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import lineQr from '../assets/line-contact.jpg';
import { useCardView } from '../useCardView';
import { trackPayment, trackUi } from '../campaign';
import type { Language } from '../language';
import { checkReportPayment, prepareReportPayment, RequestError, startReportPayment,
  type ReportPaymentOffer, type WalletResponse } from '../reportService';
import { readEntry, saveEntry } from '../session';
import { LineFriendLink } from './LineFriendLink';
import { ClaimCode, PaymentGiftDialog, type OfferSource } from './PaymentGiftDialog';
import { WalletOptions, type WalletChoice } from './WalletOptions';
import { continuationLink, needsBrowser, walletBrowser, walletTarget } from '../wallet';

const copy = {
  'zh-CN': {
    unlock: '解锁完整星盘报告',
    pay: (price: string) => `使用 TrueMoney 付款 ${price}`,
    delivery: '付款后自动生成完整报告，直接在这里阅读。',
    preparing: '正在打开 TrueMoney…', checking: '正在查询付款结果…', check: '查询付款状态',
    unconfirmed: '暂未查到付款。若你已付款，可再次查询。',
    review: '订单状态待核实，请先查询付款状态。若已扣款，请勿重复付款，可联系 LINE 客服。',
    busy: '订单正在处理中，请稍后查询付款状态。',
    startError: '暂时无法打开 TrueMoney 收银台，请重试。', checkError: '暂时无法查询付款状态，请稍后重试。',
    later: '稍后支付',
    expired: '这笔订单已关闭，原链接已失效。请通过 LINE 联系我们。',
    addLine: '添加 LINE 好友', showLineQr: '查看 LINE 二维码',
    askTitle: '这段关系，下一步怎么走？',
    askText: '该主动联系，还是再等等？把报告里让你在意的那一段发到 LINE，和我们聊聊你的疑问。',
    helpTitle: '需要帮忙查一下报告进度吗？',
    helpText: '添加 LINE 好友，把下方领取码发给我们，我们会帮你查询。',
    pdfHint: '想保存 PDF？把下方领取码发给我们。',
    paidScan: '用 LINE 扫码，或点击下方按钮', friendQr: 'LUNAMU 的 LINE 好友二维码',
  },
  th: {
    unlock: 'ปลดล็อกรายงานดวงฉบับเต็ม',
    pay: (price: string) => `ชำระ ${price} ผ่าน TrueMoney`,
    delivery: 'หลังชำระเงิน ระบบจะจัดทำรายงานฉบับเต็มให้คุณอ่านได้ที่นี่',
    preparing: 'กำลังเปิด TrueMoney…', checking: 'กำลังตรวจสอบการชำระเงิน…', check: 'ตรวจสอบการชำระเงิน',
    unconfirmed: 'ยังไม่พบยอดชำระ หากชำระแล้วสามารถตรวจสอบอีกครั้งได้',
    review: 'กรุณาตรวจสอบสถานะคำสั่งซื้อก่อน หากถูกหักเงินแล้ว โปรดอย่าชำระซ้ำ ติดต่อเจ้าหน้าที่ทาง LINE ได้เลย',
    busy: 'กำลังดำเนินการคำสั่งซื้อ กรุณารอสักครู่แล้วตรวจสอบสถานะการชำระเงิน',
    startError: 'ยังเปิดหน้าชำระเงิน TrueMoney ไม่ได้ กรุณาลองอีกครั้ง', checkError: 'ยังตรวจสอบสถานะการชำระเงินไม่ได้ กรุณาลองอีกครั้งในภายหลัง',
    later: 'ชำระภายหลัง',
    expired: 'คำสั่งซื้อนี้ปิดแล้ว ลิงก์เดิมหมดอายุ กรุณาติดต่อเราทาง LINE',
    addLine: 'เพิ่มเพื่อนใน LINE', showLineQr: 'ดูคิวอาร์โค้ด LINE',
    askTitle: 'ความสัมพันธ์นี้ควรไปต่อยังไงดี?',
    askText: 'ควรทักไปก่อนหรือรออีกนิด? ส่งส่วนที่คุณสงสัยในรายงานมาคุยกับเราทาง LINE ได้เลย',
    helpTitle: 'ให้เราช่วยเช็กสถานะรายงานไหม?',
    helpText: 'เพิ่มเพื่อนใน LINE แล้วส่งรหัสด้านล่างมาให้เราช่วยเช็กได้เลย',
    pdfHint: 'ส่งรหัสด้านล่างทาง LINE เพื่อรับไฟล์ PDF',
    paidScan: 'สแกนด้วย LINE หรือแตะปุ่มด้านล่าง',
    friendQr: 'คิวอาร์โค้ดเพิ่มเพื่อน LUNAMU ใน LINE',
  },
};

export const paymentReturnCopy = {
  'zh-CN': { loading: '正在恢复你的报告…', unavailable: '暂时无法恢复这份报告，请回到打开付款页时的浏览器重试。若已扣款，请勿重复付款。', retry: '重新加载', help: '联系 LINE 客服找回报告' },
  th: { loading: 'กำลังเปิดรายงานของคุณ…', unavailable: 'ยังเปิดรายงานนี้ไม่ได้ โปรดกลับไปที่เบราว์เซอร์ที่ใช้เปิดหน้าชำระเงิน หากถูกหักเงินแล้วอย่าชำระซ้ำ', retry: 'โหลดอีกครั้ง', help: 'ติดต่อเจ้าหน้าที่ทาง LINE เพื่อขอรับรายงาน' },
};

type Phase = 'idle' | 'starting' | 'opening' | 'options' | 'checking' | 'unconfirmed' | 'startError' | 'checkError' | 'expired' | 'busy' | 'review';
type PreparedWallet = { id: string; choice: WalletChoice; directUntil: number };

function walletChoice(result: WalletResponse, id: string, language: Language, requested: number): WalletChoice {
  const href = walletTarget(result.redirect_url!);
  const transfer = result.ticket ? continuationLink(id, language, result.ticket) : undefined;
  return {href, transfer, until: transfer ? requested + 300000 : undefined};
}
type Attempt = 'started' | 'offered';
export const paymentAttemptKey = 'lunamu-payment-attempt';
type SavedAttempt = { id: string; state: Attempt };

export type ReportPaymentHandle = { offerOnExit: (leave: () => void) => boolean };

type Props = { language: Language; reportId: string; offer: ReportPaymentOffer; onPaid: (id: string, claim: string) => void; returning?: boolean;
  children?: ReactNode; continuedWallet?: string };

export const ReportPayment = forwardRef<ReportPaymentHandle, Props>(function ReportPayment(
  { language, reportId, offer, onPaid, returning = false, children, continuedWallet }, ref,
) {
  const labels = copy[language];
  const [phase, setPhase] = useState<Phase>(continuedWallet ? 'options' : 'idle');
  const [choice, setChoice] = useState<WalletChoice | undefined>(() =>
    continuedWallet ? {href: continuedWallet, external: true} : undefined);
  const [lineOpen, setLineOpen] = useState<false | OfferSource>(false);
  const [saved] = useState(() => readEntry<SavedAttempt>(paymentAttemptKey));
  const attempt = useRef<Attempt | undefined>(saved?.id === reportId ? saved.state : undefined);
  const operation = useRef<AbortController>();
  const preparation = useRef<Promise<PreparedWallet | undefined>>();
  const [ready, setReady] = useState<PreparedWallet>();
  const launching = useRef(false);
  const awaitingReturn = useRef(false);
  const deferredExit = useRef<() => void>();
  const card = useCardView<HTMLElement>('paywall_seen');
  const paywall = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const cardTitleId = useId();

  // Mounting the free report is the first point at which an order may be created.
  useLayoutEffect(() => {
    if (!offer.prepare || returning || continuedWallet || attempt.current) return;
    const controller = new AbortController();
    let retryTimer: number | undefined;
    function schedulePreparation() {
      if (document.hidden) document.addEventListener('visibilitychange', prepare);
      else queueMicrotask(prepare);
    }
    function prepare() {
      if (controller.signal.aborted || document.hidden) return;
      document.removeEventListener('visibilitychange', prepare);
      if (attempt.current || preparation.current) return;
      const requested = Date.now();
      trackUi('wallet_prepare');
      const pending = prepareReportPayment(reportId, language, controller.signal, needsBrowser(walletBrowser()))
        .then(result => {
          if (!result.redirect_url || !result.reuse_seconds || controller.signal.aborted) return;
          const directUntil = requested + result.reuse_seconds * 1000;
          if (directUntil <= Date.now()) return;
          return { id: reportId, choice: walletChoice(result, reportId, language, requested), directUntil };
        }).catch((error): undefined => {
          if (controller.signal.aborted || attempt.current || retryTimer !== undefined) return;
          const transient = error instanceof RequestError
            ? error.status === 502 || error.status === 504 || (error.status === 503 && [
                'life_order_prepare_retry', 'life_checkout_unavailable', 'life_checkout_start_failed',
                'life_checkout_channel_link_missing',
              ].includes(error.code ?? ''))
            : error instanceof TypeError || error?.name === 'AbortError';
          // Keep the backoff outside the in-flight promise. A tap can start immediately.
          if (transient) retryTimer = window.setTimeout(schedulePreparation, 850);
        });
      preparation.current = pending;
      void pending.then(wallet => {
        if (controller.signal.aborted || preparation.current !== pending) return;
        preparation.current = undefined;
        trackUi(wallet ? 'wallet_prepared' : 'wallet_prepare_failed');
        if (!attempt.current) setReady(wallet);
      });
    }
    schedulePreparation();
    return () => {
      controller.abort();
      window.clearTimeout(retryTimer);
      document.removeEventListener('visibilitychange', prepare);
      preparation.current = undefined;
    };
  }, [reportId, language, offer.prepare, returning, continuedWallet]);

  useEffect(() => {
    if (!ready) return;
    const timeout = window.setTimeout(() => setReady(undefined), Math.max(0, ready.directUntil - Date.now()));
    return () => window.clearTimeout(timeout);
  }, [ready]);

  const remember = useCallback((state?: Attempt) => {
    attempt.current = state;
    saveEntry(paymentAttemptKey, state ? { id: reportId, state } : null);
  }, [reportId]);

  const openLineOffer = useCallback((source: OfferSource, leave?: () => void) => {
    deferredExit.current = leave;
    remember('offered');
    setLineOpen(source);
  }, [remember]);

  function stopOperation() {
    operation.current?.abort();
    operation.current = undefined;
    launching.current = false;
  }

  useImperativeHandle(ref, () => ({
    offerOnExit(leave) {
      if (attempt.current !== 'started') return false;
      openLineOffer('exit', leave);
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
    awaitingReturn.current = false;
    const controller = new AbortController();
    operation.current = controller;
    if (showProgress) setPhase('checking');
    try {
      const result = await checkReportPayment(reportId, language, controller.signal);
      if (controller.signal.aborted) return;
      if (result.paid && result.claim_code) finish(result.claim_code);
      else if (result.wallet_state === 'expired') {
        setPhase('expired');
        trackUi('wallet_expired');
        if (showOffer && attempt.current !== 'offered') openLineOffer('return');
      } else {
        if (showProgress) trackUi('payment_unconfirmed');
        setPhase('unconfirmed');
        if (showOffer && attempt.current !== 'offered') openLineOffer('return');
      }
    } catch {
      if (!controller.signal.aborted && showProgress) { setPhase('checkError'); trackUi('payment_check_failed'); }
    } finally {
      if (operation.current === controller) operation.current = undefined;
    }
  }, [finish, language, openLineOffer, reportId]);

  function launchingWallet() {
    if (attempt.current !== 'started') remember('started');
    awaitingReturn.current = true;
    setPhase('opening');
    trackPayment(reportId, 'open_cashier');
  }

  function beginClick() {
    stopOperation();
    remember('started');
    setReady(undefined);
    setLineOpen(false);
    trackPayment(reportId, 'open_payment');
    trackUi(`pay_browser_${walletBrowser()}`);
  }

  function openPrepared(event: React.MouseEvent<HTMLAnchorElement>, wallet: PreparedWallet) {
    if (launching.current || awaitingReturn.current) { event.preventDefault(); return; }
    // Preserve the native tap on the HTTPS link, including inside Facebook and Instagram.
    if (wallet.directUntil <= Date.now()) {
      event.preventDefault();
      void pay();
      return;
    }
    beginClick();
    setChoice(wallet.choice);
    trackUi('wallet_hot');
    trackUi('wallet_link_ready');
    launchingWallet();
  }

  async function pay(renew = false) {
    if (launching.current || (awaitingReturn.current && !renew)) return;
    awaitingReturn.current = false;
    if (!renew) beginClick();
    else stopOperation();
    const controller = new AbortController();
    operation.current = controller;
    launching.current = true;
    const transfer = needsBrowser(walletBrowser());
    setPhase('starting');
    try {
      const pending = preparation.current;
      if (pending) trackUi('wallet_wait');
      const prepared = pending ? await pending : undefined;
      if (controller.signal.aborted) return;
      let target = prepared?.id === reportId && prepared.directUntil > Date.now() ? prepared.choice : undefined;
      if (!target) {
        trackUi('wallet_request');
        const requested = Date.now();
        const result = await startReportPayment(reportId, language, controller.signal, transfer);
        if (controller.signal.aborted) return;
        if (result.paid && result.claim_code) { finish(result.claim_code); return; }
        if (result.wallet_state === 'expired') { trackUi('wallet_expired'); setPhase('expired'); return; }
        if (result.redirect_url) target = walletChoice(result, reportId, language, requested);
      }
      if (target) {
        setChoice(target);
        trackUi('wallet_link_ready');
        if (transfer || document.hidden) {
          setPhase('options');
          trackUi('wallet_options');
          return;
        }
        launchingWallet();
        try { location.assign(target.href); }
        catch {
          // Some embedded browsers reject scripted navigation but allow a
          // user-activated anchor. Do not request a second wallet transaction.
          awaitingReturn.current = false;
          setPhase('options');
          trackUi('wallet_options');
        }
        return;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        awaitingReturn.current = false;
        const reason = error instanceof RequestError ? error.code : undefined;
        setPhase(reason === 'life_order_needs_review' ? 'review' : reason === 'life_checkout_start_busy' ? 'busy' : 'startError');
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
    if (phase !== 'opening') return;
    // Keep observing a late app switch after showing the fallback.
    const timer = window.setTimeout(() => {
      if (document.hidden || !awaitingReturn.current) return;
      setChoice(current => current && {...current, fallback: true});
      setPhase('options');
      trackUi('wallet_still_visible');
      trackUi('wallet_options');
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [phase]);

  useEffect(() => {
    if (phase !== 'options' || !choice?.transfer) return;
    let switched = false;
    const returned = () => {
      if (document.hidden) switched = !awaitingReturn.current;
      else if (switched) { switched = false; void verify(true); }
    };
    document.addEventListener('visibilitychange', returned);
    return () => document.removeEventListener('visibilitychange', returned);
  }, [phase, choice, verify]);

  useEffect(() => {
    let hidden = false;
    let active = true;
    let initial = !continuedWallet && (returning || !!attempt.current);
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
    function onPageHide() {
      if (!hidden && awaitingReturn.current) trackUi('wallet_launch_hidden');
      else if (!hidden && launching.current) trackUi('wallet_left_waiting');
      hidden = true;
    }
    function onVisibility() {
      if (document.visibilityState === 'hidden') onPageHide();
      else { restore(); hidden = false; }
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) { hidden = true; restore(); }
    }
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
  }, [returning, verify, continuedWallet]);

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
    if (!returning) return;
    heading.current?.focus({ preventScroll: true });
    paywall.current?.scrollIntoView({ block: 'center' });
  }, [returning]);

  useEffect(() => {
    if (phase === 'options') card.current?.scrollIntoView?.({ block: 'center' });
  }, [phase, card]);

  function dismissOffer() {
    trackUi('offer_dismiss');
    deferredExit.current = undefined;
    setLineOpen(false);
  }

  const opening = phase === 'starting' || phase === 'opening';
  const options = phase === 'options' && choice;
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
          {phase === 'expired' ? <>
            <p className="text-sm text-mist" role="status">{labels.expired}</p>
            <button data-btn="offer_manual" type="button" className="button button--primary w-full"
              onClick={() => openLineOffer('manual')}>{labels.showLineQr}</button>
          </> : options ? <>
            <WalletOptions choice={options} price={offer.price} language={language}
              launch={launchingWallet} renew={() => void pay(true)} />
            <button data-btn="check_payment" type="button" className="min-h-10 text-sm text-gold underline"
              onClick={() => void verify()}>{labels.check}</button>
          </> : <>
            <p className="text-sm leading-relaxed text-mist">{labels.delivery}</p>
            {phase === 'idle' && ready?.id === reportId ?
            <a className="button button--primary w-full" href={ready.choice.href} target="_self" rel="noreferrer"
              onClick={event => openPrepared(event, ready)}>
              <BookOpen size={18} aria-hidden="true" />{labels.pay(offer.price)}
            </a> :
            <button type="button" className="button button--primary w-full" onClick={() => void pay()} disabled={opening || phase === 'checking'}>
              <BookOpen size={18} aria-hidden="true" />{opening ? labels.preparing : labels.pay(offer.price)}
            </button>}
          </>}
          {phase === 'checking' && <p className="text-sm text-mist" role="status">{labels.checking}</p>}
          {(phase === 'unconfirmed' || phase === 'startError' || phase === 'checkError' || phase === 'review' || phase === 'busy') && <div className="text-sm text-mist">
            <p role="status">{labels[phase]}</p>
            <div className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-gold">
              <button data-btn="check_payment" type="button" className="underline" onClick={() => void verify()}>{labels.check}</button>
              {phase === 'unconfirmed' ? <button data-btn="offer_manual" type="button" className="underline" aria-haspopup="dialog"
                onClick={() => openLineOffer('manual')}>{labels.showLineQr}</button> :
                <LineFriendLink page="preview_report" support className="underline">{labels.addLine}</LineFriendLink>}
            </div>
          </div>}
          {(opening || options) && <button data-btn="pay_later" type="button" className="text-sm text-mist underline" onClick={() => {
            stopOperation();
            awaitingReturn.current = false;
            setPhase('idle');
            openLineOffer('exit');
          }}>{labels.later}</button>}
      </section>
    </div>
    {lineOpen && <PaymentGiftDialog paid={false} language={language} price={offer.price}
      source={lineOpen} onDismiss={dismissOffer}
      onContinue={phase === 'expired' ? undefined : () => { deferredExit.current = undefined; void pay(); }}
      onLeave={deferredExit.current && (() => {
        const leave = deferredExit.current;
        dismissOffer();
        leave?.();
      })}/>}
  </>;
});

export function PaidLineContact({ language, reportId, claim, help = false }: {
  language: Language; reportId: string; claim: string; help?: boolean;
}) {
  const labels = copy[language];
  const titleId = useId();
  const contactPage = help ? 'generating_full' : 'full_report';
  const card = useCardView<HTMLElement>('line_card_seen');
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
      <ClaimCode language={language} claim={claim}/>
    </div>
  </section>;
}
