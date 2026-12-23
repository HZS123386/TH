import { BookOpen, LockKeyhole, MessageCircle, Sparkle } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useId, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import lineQr from '../assets/line-contact.jpg';
import { useCardView } from '../useCardView';
import { trackPayment, trackUi } from '../campaign';
import type { Language } from '../language';
import { checkReportPayment, prepareReportPayment, startReportPayment,
  type ReportPaymentOffer, type WalletResponse } from '../reportService';
import { readEntry, saveEntry } from '../session';
import { LineFriendLink } from './LineFriendLink';
import { ClaimCode, PaymentGiftDialog } from './PaymentGiftDialog';
import { WalletOptions, type WalletChoice } from './WalletOptions';
import { continuationLink, needsBrowser, walletBrowser, walletLinks } from '../wallet';

const copy = {
  'zh-CN': {
    unlock: '解锁完整星盘报告',
    pay: (price: string) => `用 TrueMoney 支付 ${price}`,
    delivery: '付款后自动生成完整报告，直接在这里阅读。',
    preparing: '正在打开 TrueMoney…', checking: '正在查询付款结果…', check: '查询付款状态',
    unconfirmed: '暂未查到付款。已扣款请等待并查询状态，无需重复支付。',
    resume: '未付款，继续原订单', waiting: '正在获取原订单链接，请留在本页。链接准备好后，点击打开 TrueMoney。',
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
    unconfirmed: 'ยังไม่พบยอดชำระ หากถูกหักเงินแล้ว กรุณารอและตรวจสอบอีกครั้ง ไม่ต้องชำระซ้ำ',
    resume: 'ยังไม่ได้ชำระ ดำเนินการต่อในรายการเดิม', waiting: 'กำลังเตรียมลิงก์ กรุณาอยู่หน้านี้ เมื่อพร้อมแล้วให้แตะเปิด TrueMoney',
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
  'zh-CN': { loading: '正在恢复你的报告…', unavailable: '暂时无法恢复这份报告，请用打开付款页时的浏览器再试。', retry: '重新加载' },
  th: { loading: 'กำลังเปิดรายงานของคุณ…', unavailable: 'ยังเปิดรายงานนี้ไม่ได้ โปรดลองใหม่ในเบราว์เซอร์ที่ใช้เปิดหน้าชำระเงิน', retry: 'โหลดอีกครั้ง' },
};

type Phase = 'idle' | 'starting' | 'opening' | 'options' | 'checking' | 'unconfirmed' | 'startError' | 'checkError' | 'expired';
type PreparedWallet = { id: string; choice: WalletChoice; directUntil: number };

function walletChoice(result: WalletResponse, id: string, language: Language, requested: number): WalletChoice {
  const links = walletLinks(result.redirect_url!);
  const transfer = result.ticket ? continuationLink(id, language, result.ticket) : undefined;
  return {...links, transfer, until: transfer ? requested + 300000 : undefined};
}
type Attempt = 'started' | 'offered' | 'install';
export const paymentAttemptKey = 'lunamu-payment-attempt';
type SavedAttempt = { id: string; state: Attempt };

export type ReportPaymentHandle = { offerOnExit: (leave: () => void) => boolean };

type Props = { language: Language; reportId: string; offer: ReportPaymentOffer; onPaid: (id: string, claim: string) => void; returning?: boolean;
  children?: ReactNode; continuedWallet?: string };

export const ReportPayment = forwardRef<ReportPaymentHandle, Props>(function ReportPayment(
  { language, reportId, offer, onPaid, returning = false, children, continuedWallet }, ref,
) {
  const labels = copy[language];
  const embedded = needsBrowser(walletBrowser());
  const [slow, setSlow] = useState(false);
  const [phase, setPhase] = useState<Phase>(continuedWallet ? 'options' : 'idle');
  const [choice, setChoice] = useState<WalletChoice | undefined>(() =>
    continuedWallet ? {...walletLinks(continuedWallet), external: true} : undefined);
  const [lineOpen, setLineOpen] = useState<false | 'gift' | 'qr'>(false);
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
        }).catch(() => undefined);
      preparation.current = pending;
      void pending.then(wallet => {
        if (controller.signal.aborted || preparation.current !== pending) return;
        preparation.current = undefined;
        trackUi(wallet ? 'wallet_prepared' : 'wallet_prepare_failed');
        if (!attempt.current) setReady(wallet);
      });
    }
    if (document.hidden) document.addEventListener('visibilitychange', prepare);
    else queueMicrotask(prepare);
    return () => {
      controller.abort();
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

  const openLineOffer = useCallback((leave?: () => void, qr = false) => {
    deferredExit.current = leave;
    remember('offered');
    setLineOpen(qr ? 'qr' : 'gift');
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
        if (showOffer && attempt.current !== 'offered') openLineOffer();
      } else {
        if (showProgress) trackUi('payment_unconfirmed');
        setPhase('unconfirmed');
        // Keep the receipt and original order in view on an in-app return.
        if (!embedded && showOffer && attempt.current !== 'offered') openLineOffer();
      }
    } catch {
      if (!controller.signal.aborted && showProgress) { setPhase('checkError'); trackUi('payment_check_failed'); }
    } finally {
      if (operation.current === controller) operation.current = undefined;
    }
  }, [embedded, finish, language, openLineOffer, reportId]);

  function launchingWallet() {
    remember('started');
    awaitingReturn.current = true;
    setPhase('opening');
    trackPayment(reportId, 'open_cashier');
  }

  function openingStore() {
    // Coming back from installing the app should leave the same checkout ready.
    awaitingReturn.current = false;
    remember('install');
  }

  function beginClick(source: 'primary' | 'offer') {
    stopOperation();
    remember('started');
    setReady(undefined);
    setLineOpen(false);
    trackPayment(reportId, 'open_payment', {source, amountMinor: offer.amountMinor});
    trackUi(`pay_browser_${walletBrowser()}`);
  }

  function openPrepared(event: React.MouseEvent<HTMLAnchorElement>, wallet: PreparedWallet) {
    if (launching.current || awaitingReturn.current) { event.preventDefault(); return; }
    // Preserve native link activation. In particular, Chrome intents need the original tap.
    if (wallet.directUntil <= Date.now()) {
      event.preventDefault();
      void pay();
      return;
    }
    beginClick('primary');
    setChoice(wallet.choice);
    trackUi('wallet_hot');
    trackUi('wallet_link_ready');
    launchingWallet();
  }

  async function pay(source: 'primary' | 'offer' | 'renew' = 'primary') {
    const renew = source === 'renew';
    const tappedAt = Date.now();
    if (launching.current || (awaitingReturn.current && !renew)) return;
    awaitingReturn.current = false;
    if (!renew) beginClick(source);
    else stopOperation();
    const controller = new AbortController();
    operation.current = controller;
    launching.current = true;
    const transfer = needsBrowser(walletBrowser());
    setSlow(false);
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
        // After a long wait or lost activation, a direct tap reuses the same link.
        const needsTap = transfer && (!target.store || navigator.userActivation?.isActive === false ||
          Date.now() - tappedAt >= 1200);
        if (renew || document.hidden || needsTap) {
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
    if (phase !== 'starting' || !embedded) return;
    const timer = window.setTimeout(() => setSlow(true), 1200);
    return () => window.clearTimeout(timer);
  }, [phase, embedded]);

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
      if (document.hidden) switched = !awaitingReturn.current && attempt.current !== 'install';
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
        void verify(attempt.current !== 'install');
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
              onClick={() => openLineOffer(undefined, true)}>{labels.showLineQr}</button>
          </> : embedded && (phase === 'unconfirmed' || phase === 'checkError') ? <>
            <p role="status" className="text-sm leading-relaxed text-mist">{labels[phase]}</p>
            <button data-btn="check_payment" type="button" className="button button--primary w-full"
              onClick={() => void verify()}>{labels.check}</button>
            {phase === 'unconfirmed' && <button type="button" data-btn="renew_transfer"
              className="min-h-11 w-full rounded-full border border-gold/50 px-3 text-sm font-semibold text-gold"
              onClick={() => void pay('renew')}>{labels.resume}</button>}
            <button data-btn="offer_manual" type="button" className="min-h-10 text-sm text-gold underline" aria-haspopup="dialog"
              onClick={() => openLineOffer(undefined, true)}>{labels.showLineQr}</button>
          </> : options ? <>
            <WalletOptions choice={options} price={offer.price} language={language}
              launch={launchingWallet} openStore={openingStore} renew={() => void pay('renew')} />
            <button data-btn="check_payment" type="button" className="min-h-10 text-sm text-gold underline"
              onClick={() => void verify()}>{labels.check}</button>
          </> : <>
            <p className="text-sm leading-relaxed text-mist">{labels.delivery}</p>
            {phase === 'idle' && ready?.id === reportId ?
            <a className="button button--primary w-full" href={ready.choice.intent ?? ready.choice.href} target="_self" rel="noreferrer"
              onClick={event => openPrepared(event, ready)}>
              <BookOpen size={18} aria-hidden="true" />{labels.pay(offer.price)}
            </a> :
            <button type="button" className="button button--primary w-full" onClick={() => void pay()} disabled={opening || phase === 'checking'}>
              <BookOpen size={18} aria-hidden="true" />{opening ? labels.preparing : labels.pay(offer.price)}
            </button>}
          </>}
          {phase === 'checking' && <p className="text-sm text-mist" role="status">{labels.checking}</p>}
          {phase === 'starting' && slow && <p role="status" className="text-sm text-mist">{labels.waiting}</p>}
          {(phase === 'startError' || (!embedded && (phase === 'unconfirmed' || phase === 'checkError'))) && <div className="text-sm text-mist">
            <p role="status">{labels[phase]}</p>
            <div className="mt-1 flex flex-wrap justify-center gap-x-4 gap-y-1 text-gold">
              <button data-btn="check_payment" type="button" className="underline" onClick={() => void verify()}>{labels.check}</button>
              {phase === 'unconfirmed' && <button data-btn="offer_manual" type="button" className="underline" aria-haspopup="dialog"
                onClick={() => openLineOffer(undefined, true)}>{labels.showLineQr}</button>}
            </div>
          </div>}
          {(opening || options) && <button data-btn="pay_later" type="button" className="text-sm text-mist underline" onClick={() => {
            stopOperation();
            awaitingReturn.current = false;
            setPhase('idle');
            openLineOffer();
          }}>{labels.later}</button>}
      </section>
    </div>
    {lineOpen && <PaymentGiftDialog paid={false} language={language} price={offer.price}
      startWithQr={lineOpen === 'qr'} onDismiss={dismissOffer}
      onContinue={phase === 'expired' ? undefined : () => { deferredExit.current = undefined; void pay('offer'); }}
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
