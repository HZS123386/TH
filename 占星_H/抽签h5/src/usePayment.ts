import { useCallback, useEffect, useRef, useState } from 'react';
import { setActivityOrder, track } from './activity';
import { trackCheckoutClick } from './metaPixel';
import { lots, readingFor, type Reading } from './fortune';
import { activeOrder, checkoutLink, firstLineOffer, OrderError, orderRequest, rearmPendingOffer, rememberOrder } from './orderClient';
import { newId, trueMoneyMethod, type OrderView } from './payment';
import { walletTarget } from './wallet';
import { reportHash, requestFor } from './report';
import { useLanguage } from './Language';
import { useWalletLaunch } from './useWalletLaunch';
import { useReport } from './useReport';

type Phase = 'idle' | 'preparing' | 'opening' | 'checking' | 'restoring' | 'restoreError' | 'failed' | 'reviewing' | 'reviewError';
// Preserve the reason for the invitation while payment checks and report generation continue.
const offerStatus = { return: 'pending', stayed: 'pending', paid: 'paid', reopen: 'paid' } as const;
type LineOffer = keyof typeof offerStatus;
const notices = {
  '': ['', '', ''],
  pending: ['暂未确认到账。已付款请稍候或查询状态，无需再次支付。', 'ยังไม่พบยอดชำระ หากชำระแล้ว โปรดรอสักครู่หรือตรวจสอบสถานะ ไม่ต้องชำระซ้ำ', 'Payment is not confirmed yet. If you have paid, wait or check the status. Do not pay again.'],
  prepare: ['暂时无法准备订单，原签已保留。','เตรียมคำสั่งซื้อไม่ได้ในขณะนี้ ใบเซียมซีของคุณยังอยู่','We could not prepare the order. Your fortune is still here.'],
  review: ['仍可回看原签。暂时无法核对原订单，请在抽签时使用的浏览器中重试。','ยังอ่านใบเดิมได้ โปรดลองตรวจสอบคำสั่งซื้ออีกครั้งในเบราว์เซอร์ที่ใช้เสี่ยงเซียมซี','You can still read your fortune. Try checking the order in the browser you used to draw.'],
  check: ['暂时无法核对订单。请回到最初抽签的页面查询支付状态，已付款请勿重复支付。','ยังตรวจสอบไม่ได้ โปรดกลับไปตรวจสอบสถานะที่หน้าเดิมที่เสี่ยงเซียมซี หากชำระแล้วอย่าชำระซ้ำ','Return to the page where you drew your fortune and check the status. If you paid, do not pay again.'],
  original: ['请回到最初抽签的页面（如 Instagram 或 Facebook 内），点「查询支付状态」。已付款请勿重复支付。','กลับไปที่หน้าเดิมที่เสี่ยงเซียมซี เช่น ใน Instagram หรือ Facebook แล้วแตะ “ตรวจสอบสถานะการชำระเงิน” หากชำระแล้วอย่าชำระซ้ำ','Go back to where you drew your fortune, for example in Instagram or Facebook, and tap Check payment status. Do not pay again.'],
  storage: ['当前浏览器无法保存订单凭证。请允许 Cookie 或在系统浏览器中打开后再试。尚未发起付款。','เบราว์เซอร์บันทึกข้อมูลคำสั่งซื้อไม่ได้ โปรดอนุญาตคุกกี้หรือเปิดในเบราว์เซอร์ของเครื่อง ยังไม่ได้เริ่มชำระเงิน','This browser cannot save your order. Allow cookies or use your system browser. No payment has been started.'],
  blocked: ['当前浏览器未能打开收银台，请用下方原订单继续。','เบราว์เซอร์เปิดหน้าชำระเงินไม่ได้ ให้ดำเนินการต่อด้วยรายการเดิมด้านล่าง','Checkout did not open. Continue with the same order below.'],
  missing: ['请用原浏览器打开，并允许本站保存订单凭证后重试。','โปรดเปิดในเบราว์เซอร์เดิมและอนุญาตให้เว็บไซต์นี้บันทึกข้อมูลคำสั่งซื้อ','Open in the original browser, allow this site to store your order information, and try again.'],
  unavailable: ['解签服务暂时不可用，本次未发起支付。','บริการคำทำนายไม่พร้อมใช้งาน ยังไม่มีการเรียกเก็บเงิน','The reading service is unavailable. Payment was not started.'],
  cashier: ['暂时无法打开收银台，请先查询付款状态。','เปิดหน้าชำระเงินไม่ได้ โปรดตรวจสอบสถานะก่อน','Unable to open checkout. Check your payment status first.'],
} as const;

export function usePayment(restore: (reading: Reading, id: string) => void) {
  const report = useReport();
  const { language: selectedLanguage, text } = useLanguage();
  const languageRef = useRef(selectedLanguage);
  languageRef.current = selectedLanguage;
  const { open, reset: clearReport } = report;
  const [initial] = useState(activeOrder);
  const id = useRef(initial);
  const review = useRef<Reading>();
  const [order, setOrder] = useState<OrderView>();
  const [phase, setPhase] = useState<Phase>(initial ? 'restoring' : 'idle');
  const [noticeCode, setNotice] = useState<keyof typeof notices>('');
  const [zh, th, en] = notices[noticeCode];
  const notice = text(zh, th, en);
  const [offer, setOffer] = useState<LineOffer>();
  const offered = useRef(new Set<string>());
  const invite = useCallback((key: string, reason: Exclude<LineOffer, 'reopen'>) => {
    const status = offerStatus[reason];
    const marker = key + status;
    if (offered.current.has(marker) || !firstLineOffer(key, status)) return;
    offered.current.add(marker);
    setOffer(reason);
  }, []);
  const onDeparture = useCallback(() => {
    const key = id.current;
    if (!key) return;
    offered.current.delete(key + 'pending');
    rearmPendingOffer(key);
  }, []);
  const { visit, help, needsTap, wechat, resetLaunch, beginWallet, blocked, copying, returned } = useWalletLaunch(onDeparture);
  const dismissLine = () => setOffer(undefined);
  const showPaidGift = () => { if (order?.status === 'paid') setOffer('reopen'); };
  const [revision, setRevision] = useState(0);
  const operation = useRef<symbol>();
  const backgroundCheck = useRef<symbol>();
  const reset = useCallback(() => {
    id.current = '';
    review.current = undefined;
    resetLaunch();
    setOffer(undefined);
    operation.current = undefined;
    clearReport();
    setActivityOrder('');
    rememberOrder('');
    setOrder(undefined);
    setPhase('idle');
    setNotice('');
  }, [clearReport, resetLaunch]);

  const prepare = useCallback(async (reading: Reading, drawId?: string) => {
    if (review.current) return;
    const key = drawId || id.current || newId();
    const retry = key === id.current;
    id.current = key;
    setActivityOrder(key);
    if (!retry) track('preview_ready', 'preview_report', key);
    setPhase('preparing');
    setNotice('');
    const { number, topic, language } = requestFor(reading, languageRef.current);
    try {
      const result = await orderRequest('prepare', key, { number, topic, language });
      if (id.current !== key) return;
      setOrder(result);
      setPhase('idle');
    } catch (error) {
      if (id.current === key) {
        setPhase('failed');
        setNotice(error instanceof OrderError && error.message === 'storage_blocked' ? 'storage' : 'prepare');
      }
    }
  }, []);

  const receive = useCallback((result: OrderView, returning: boolean, showReport = true, showThanks = true) => {
    const lot = lots.find(candidate => candidate.number === result.number);
    if (!lot) throw new OrderError('invalid_draw');
    if (returning) restore(readingFor(lot, result.question, result.topic), result.id);
    setOrder(result);
    setPhase('idle');
    setNotice(result.status === 'pending' ? 'pending' : '');
    if (result.status === 'paid') {
      resetLaunch();
      setOffer(previous => previous && offerStatus[previous] === 'pending' ? undefined : previous);
      if (showThanks) invite(result.id, 'paid');
      if (showReport) void open(result);
    }
  }, [open, restore, invite, resetLaunch]);

  const check = useCallback(async function check(reason: 'return' | 'manual' | 'poll' | 'focus' | 'review') {
    const key = id.current;
    if (!key || operation.current) return;
    const task = operation.current = Symbol();
    const returning = reason === 'return';
    const attempt = visit.current;
    const walletReturn = attempt.state === 'returned';
    const walletNotOpened = attempt.state === 'stayed' && !attempt.blurred && reason === 'poll';
    const background = reason === 'poll' || (reason === 'focus' && !walletReturn);
    if (background) backgroundCheck.current = task;
    else setPhase(returning ? 'restoring' : reason === 'review' ? 'reviewing' : 'checking');
    try {
      const result = await orderRequest('check', key, { resumeWallet: true, walletReturn, walletNotOpened: walletNotOpened || undefined });
      if (task !== operation.current) return;
      const original = review.current;
      if (original && (original.lot.number !== result.number || original.topic !== result.topic ||
          (result.status !== 'unpaid' && original.question !== result.question))) {
        throw new OrderError('different_draw');
      }
      if (returning || (reason === 'review' && result.status === 'pending')) rememberOrder(key);
      // Looking up a previously paid draw or reloading a report is not a new payment.
      receive(result, returning, reason !== 'review', reason !== 'review' && (!returning || walletReturn));
      // A second tap, a copy, leaving the page or a newer order supersedes a slow inquiry.
      const stillHere = walletNotOpened && attempt.state === 'stayed' && !attempt.blurred &&
        !document.hidden && !location.hash.startsWith('#/lots');
      if (visit.current === attempt && (walletReturn || stillHere)) {
        attempt.state = stillHere ? 'assisted' : 'idle';
        if (result.status === 'pending' && result.walletUnpaid && (walletReturn || result.redirect_url)) {
          invite(key, walletReturn ? 'return' : 'stayed');
        }
      }
      if (result.status === 'pending' && !result.redirect_url && visit.current === attempt) resetLaunch();
      if (reason === 'manual') setRevision(n => n + 1);
    } catch (error) {
      if (task !== operation.current) return;
      if (reason === 'review') {
        setPhase('reviewError');
        setNotice('review');
        return;
      }
      setPhase(returning ? 'restoreError' : 'failed');
      setNotice(error instanceof OrderError && error.message === 'order_not_found' ? 'original' : 'check');
    } finally {
      if (operation.current === task) {
        operation.current = undefined;
        // A return during an earlier poll still needs its own verified wallet inquiry.
        if (visit.current !== attempt && visit.current.state === 'returned' && !document.hidden) void check('focus');
      }
    }
  }, [receive, invite, resetLaunch, visit]);

  // Browsing a record never creates an order, starts a wallet or regenerates a report.
  function revisit(key: string, reading: Reading) {
    if (key === id.current && (order || phase === 'preparing')) return;
    reset();
    id.current = key;
    review.current = reading;
    setActivityOrder(key);
    void check('review');
  }

  useEffect(() => {
    if (!initial) return;
    let alive = true;
    queueMicrotask(() => {
      if (!alive || initial !== id.current) return;
      setActivityOrder(initial);
      const cashierReturn = new URLSearchParams(location.search).get('payment_return') === '1';
      const navigation = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
      if (cashierReturn || navigation?.type === 'back_forward') returned();
      track(cashierReturn ? 'payment_return' : 'restore_order', 'preview_report', initial);
      void check('return');
    });
    return () => { alive = false; operation.current = undefined; };
  }, [initial, check, returned]);

  useEffect(() => {
    if (order?.status !== 'pending') return;
    const resume = () => {
      if (document.hidden || location.hash.startsWith('#/lots')) return;
      if (visit.current.state === 'away') returned();
      if (phase === 'opening' && !operation.current) setPhase('idle');
      void check('focus');
    };
    const onReturn = (event: PageTransitionEvent) => {
      if (event.persisted) {
        if (visit.current.state === 'opening') returned();
        resume();
      }
    };
    window.addEventListener('pageshow', onReturn);
    window.addEventListener('focus', resume);
    document.addEventListener('visibilitychange', resume);
    let count = 0;
    const poll = () => {
      if (!document.hidden && !location.hash.startsWith('#/lots')) void check('poll');
      timer = window.setTimeout(poll, ++count < 12 ? 4000 : 30000);
    };
    let timer = window.setTimeout(poll, 4000);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pageshow', onReturn);
      window.removeEventListener('focus', resume);
      document.removeEventListener('visibilitychange', resume);
    };
  }, [order?.status, phase === 'opening', revision, check, returned, visit]);

  async function pay(reading: Reading) {
    if (!order || order.id !== id.current || (operation.current && operation.current !== backgroundCheck.current)) return;
    if (order.status === 'paid') {
      if (report.state.status === 'ready') {
        window.location.hash = reportHash;
        rememberOrder(order.id);
      }
      else void open(order, report.state.status === 'error');
      return;
    }
    const task = operation.current = Symbol();
    const { id: key, number, amount } = order;
    setPhase('opening');
    setNotice('');
    rememberOrder(key);
    try {
      const checkout = orderRequest('start', key, {
        number, amount, language: selectedLanguage, question: reading.question, method: trueMoneyMethod, checkout: 'pay',
      });
      // Start the gateway request first. Count the click even if checkout later fails.
      if (order.status === 'unpaid') trackCheckoutClick(key, amount, order.currency);
      const result = await checkout;
      if (task !== operation.current) return;
      if (result.status === 'paid') {
        receive(result, false);
        return;
      }
      const target = walletTarget(checkoutLink(result));
      if (!target) throw new OrderError('invalid_wallet');
      setOrder(result);
      // The request can finish after a tab switch. Never open an app in the
      // background or start another checkout when the visitor returns.
      if (document.hidden || location.hash.startsWith('#/lots')) {
        track('open_cashier', 'preview_report', key);
        setPhase('idle');
        return;
      }
      // The gateway has already issued the link. A fresh user gesture can use it immediately.
      setPhase('idle');
      try {
        beginWallet(target.kind === 'mobile', () => location.assign(target.primary));
      } catch {
        // Some WebViews throw on intent: instead of following its fallback.
        if (target.kind === 'mobile' && target.primary !== target.browser && !document.hidden) {
          try { location.assign(target.browser); return; } catch { /* Show the same-order options below. */ }
        }
        if (target.kind === 'mobile') blocked();
        else resetLaunch();
        track('cashier_failed', 'preview_report', key);
        setPhase('idle');
        setNotice('blocked');
      }
    } catch (error) {
      if (task !== operation.current) return;
      resetLaunch();
      track('cashier_failed', 'preview_report', key);
      if (error instanceof OrderError && error.message === 'order_not_found') {
        setPhase('failed');
        setNotice('missing');
        return;
      }
      const current = await orderRequest('check', key, { resumeWallet: true }).catch(() => null);
      if (task !== operation.current) return;
      if (current?.status === 'paid') { receive(current, false); return; }
      if (current) setOrder(current);
      setPhase('failed');
      setNotice(error instanceof OrderError && error.message === 'service_unavailable' ?
        'unavailable' : 'cashier');
    } finally {
      if (operation.current === task) operation.current = undefined;
    }
  }

  // A real link lets a second tap carry a fresh user gesture when an in-app browser blocked the jump.
  const wallet = order?.status === 'pending' && order.mode === 'live' && order.redirect_url
    ? walletTarget(order.redirect_url) : undefined;
  const lineOffer = offer && order?.status === offerStatus[offer] ? offer : undefined;
  return { ...report, reset, prepare, revisit, pay, order, phase, notice, check, wallet,
    reviewing: !!review.current,
    beginWallet, walletHelp: help, needsTap, wechat, copying, lineOpen: !!lineOffer, lineOffer, dismissLine, showPaidGift,
    recoveryCode: phase === 'restoreError' ? id.current.slice(0,12) : '',
    busy: report.busy || phase === 'opening' || phase === 'checking' || phase === 'restoring',
    stopWaiting: clearReport };
}
