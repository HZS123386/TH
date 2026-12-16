import { useCallback, useEffect, useRef, useState } from 'react';
import { flushOnLeave, setActivityOrder, track } from './activity';
import { lots, readingFor, type Reading } from './fortune';
import { activeOrder, checkoutLink, firstLineOffer, OrderError, orderRequest, rememberOrder } from './orderClient';
import { newId, trueMoneyMethod, walletKind, type OrderView } from './payment';
import { reportHash, requestFor } from './report';
import { useReport } from './useReport';

type Phase = 'idle' | 'preparing' | 'opening' | 'checking' | 'restoring' | 'restoreError' | 'failed' | 'reviewing' | 'reviewError';
const unconfirmed = '暂未确认到账。已付款请稍候或查询状态，无需再次支付。';

export function usePayment(restore: (reading: Reading, id: string) => void) {
  const report = useReport();
  const { open, reset: clearReport } = report;
  const [initial] = useState(activeOrder);
  const id = useRef(initial);
  const review = useRef<Reading>();
  const [order, setOrder] = useState<OrderView>();
  const [phase, setPhase] = useState<Phase>(initial ? 'restoring' : 'idle');
  const [notice, setNotice] = useState('');
  const [lineOpen, setLineOpen] = useState(false);
  const offered = useRef('');
  const walletVisit = useRef<'idle' | 'opening' | 'away' | 'returned'>('idle');
  const beginWallet = () => { walletVisit.current = 'opening'; };
  const dismissLine = () => setLineOpen(false);
  const [revision, setRevision] = useState(0);
  const operation = useRef<symbol>();
  const backgroundCheck = useRef<symbol>();
  const reset = useCallback(() => {
    id.current = '';
    review.current = undefined;
    walletVisit.current = 'idle';
    setLineOpen(false);
    operation.current = undefined;
    clearReport();
    setActivityOrder('');
    rememberOrder('');
    setOrder(undefined);
    setPhase('idle');
    setNotice('');
  }, [clearReport]);

  const prepare = useCallback(async (reading: Reading, drawId?: string) => {
    if (review.current) return;
    const key = drawId || id.current || newId();
    const retry = key === id.current;
    id.current = key;
    setActivityOrder(key);
    if (!retry) track('preview_ready', 'preview_report', key);
    setPhase('preparing');
    setNotice('');
    const { number, topic, language } = requestFor(reading, navigator.language);
    try {
      const result = await orderRequest('prepare', key, { number, topic, language });
      if (id.current !== key) return;
      setOrder(result);
      setPhase('idle');
    } catch {
      if (id.current === key) {
        setPhase('failed');
        setNotice('暂时无法准备订单，原签已保留。');
      }
    }
  }, []);

  const receive = useCallback((result: OrderView, returning: boolean, showReport = true) => {
    const lot = lots.find(candidate => candidate.number === result.number);
    if (!lot) throw new OrderError('invalid_draw');
    if (returning) restore(readingFor(lot, result.question, result.topic), result.id);
    setOrder(result);
    setPhase('idle');
    setNotice(result.status === 'pending' ? unconfirmed : '');
    if (result.status === 'paid') {
      walletVisit.current = 'idle';
      setLineOpen(false);
      if (showReport) void open(result);
    }
  }, [open, restore]);

  const check = useCallback(async (reason: 'return' | 'manual' | 'poll' | 'focus' | 'review') => {
    const key = id.current;
    if (!key || operation.current) return;
    const task = operation.current = Symbol();
    const returning = reason === 'return';
    // If the page never lost visibility or focus, the WebView may have blocked the app link.
    if (walletVisit.current === 'opening' && (reason === 'poll' || reason === 'manual')) walletVisit.current = 'idle';
    const walletReturn = walletVisit.current === 'returned';
    if (reason === 'poll') backgroundCheck.current = task;
    if (reason !== 'poll') setPhase(returning ? 'restoring' : reason === 'review' ? 'reviewing' : 'checking');
    try {
      const result = await orderRequest('check', key, { resumeWallet: true, walletReturn });
      if (task !== operation.current) return;
      const original = review.current;
      if (original && (original.lot.number !== result.number || original.topic !== result.topic ||
          (result.status !== 'unpaid' && original.question !== result.question))) {
        throw new OrderError('different_draw');
      }
      if (returning || (reason === 'review' && result.status === 'pending')) rememberOrder(key);
      receive(result, returning, reason !== 'review');
      if (walletReturn) {
        walletVisit.current = 'idle';
        if (result.status === 'pending' && result.walletUnpaid && offered.current !== key && firstLineOffer(key)) {
          offered.current = key;
          setLineOpen(true);
        }
      }
      if (reason === 'manual') setRevision(n => n + 1);
    } catch {
      if (task !== operation.current) return;
      if (reason === 'review') {
        setPhase('reviewError');
        setNotice('仍可回看原签。暂时无法核对原订单，请在抽签时使用的浏览器中重试。');
        return;
      }
      setPhase(returning ? 'restoreError' : 'failed');
      setNotice('暂时无法核对订单，请在付款时使用的浏览器中重试。');
    } finally {
      if (operation.current === task) operation.current = undefined;
    }
  }, [receive]);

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
      const returned = new URLSearchParams(location.search).get('payment_return') === '1';
      const navigation = performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
      if (returned || navigation?.type === 'back_forward') walletVisit.current = 'returned';
      track(returned ? 'payment_return' : 'restore_order', 'preview_report', initial);
      void check('return');
    });
    return () => { alive = false; operation.current = undefined; };
  }, [initial, check]);

  useEffect(() => {
    // Listen before assigning the wallet link. Some WebViews hide synchronously on launch.
    const leave = () => {
      if (walletVisit.current === 'opening') walletVisit.current = 'away';
    };
    const onVisibility = () => { if (document.hidden) leave(); };
    window.addEventListener('pagehide', leave);
    window.addEventListener('blur', leave);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('blur', leave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  useEffect(() => {
    if (order?.status !== 'pending') return;
    const resume = () => {
      if (document.hidden || location.hash.startsWith('#/lots')) return;
      if (walletVisit.current === 'away') walletVisit.current = 'returned';
      if (phase === 'opening' && !operation.current) setPhase('idle');
      void check('focus');
    };
    const onReturn = (event: PageTransitionEvent) => {
      if (event.persisted) {
        if (walletVisit.current === 'opening') walletVisit.current = 'returned';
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
  }, [order?.status, phase === 'opening', revision, check]);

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
      const result = await orderRequest('start', key, {
        number, amount, question: reading.question, method: trueMoneyMethod, checkout: 'pay',
      });
      if (task !== operation.current) return;
      if (result.status === 'paid') {
        receive(result, false);
        return;
      }
      const target = checkoutLink(result);
      setOrder(result);
      track('open_cashier', 'preview_report', key);
      // Navigate in the current tab as soon as paySingle supplies the order-specific URL.
      beginWallet();
      location.assign(target);
      flushOnLeave();
      window.setTimeout(() => {
        if (id.current === key) setPhase(value => value === 'opening' ? 'idle' : value);
      }, 2500);
    } catch (error) {
      if (task !== operation.current) return;
      walletVisit.current = 'idle';
      track('cashier_failed', 'preview_report', key);
      if (error instanceof OrderError && error.message === 'order_not_found') {
        setPhase('failed');
        setNotice('请用原浏览器打开，并允许本站保存订单凭证后重试。');
        return;
      }
      const current = await orderRequest('check', key, { resumeWallet: true }).catch(() => null);
      if (task !== operation.current) return;
      if (current?.status === 'paid') { receive(current, false); return; }
      if (current) setOrder(current);
      setPhase('failed');
      setNotice(error instanceof OrderError && error.message === 'service_unavailable' ?
        '解签服务暂时不可用，本次未发起支付。' : '暂时无法打开收银台，请先查询付款状态。');
    } finally {
      if (operation.current === task) operation.current = undefined;
    }
  }

  // A real link lets a second tap carry a fresh user gesture when an in-app browser blocked the jump.
  const walletLink = order?.status === 'pending' && order.redirect_url && walletKind(order.redirect_url)
    ? order.redirect_url : undefined;
  return { ...report, reset, prepare, revisit, pay, order, phase, notice, check, walletLink,
    reviewing: !!review.current,
    beginWallet, lineOpen: lineOpen && order?.status === 'pending', dismissLine,
    busy: report.busy || phase === 'opening' || phase === 'checking' || phase === 'restoring',
    stopWaiting: clearReport };
}
