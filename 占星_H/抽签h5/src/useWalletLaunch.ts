import { useCallback, useEffect, useRef, useState } from 'react';
import { flushOnLeave, track } from './activity';
import { detectMetaBrowser, isWeChat } from './browser';

type Visit = { state: 'idle' | 'opening' | 'away' | 'returned' | 'stayed' | 'assisted'; blurred?: boolean };

// Observe the navigation only. Neither a timer nor a focus event can prove that an app opened.
export function useWalletLaunch(onDeparture: () => void) {
  const visit = useRef<Visit>({ state: 'idle' });
  const timer = useRef<number>();
  const [help, setHelp] = useState(false);
  const [wechat] = useState(() => isWeChat(navigator.userAgent));
  const [meta] = useState(() => !!detectMetaBrowser(navigator.userAgent));
  const [needsTap, setNeedsTap] = useState(false);

  const resetLaunch = useCallback(() => {
    window.clearTimeout(timer.current);
    visit.current = { state: 'idle' };
    setHelp(false);
    setNeedsTap(false);
  }, []);

  const stayed = useCallback((attempt: Visit) => {
    if (attempt !== visit.current || attempt.state !== 'opening') return;
    if (document.hidden || location.hash.startsWith('#/lots') || (attempt.blurred && !wechat)) {
      attempt.state = 'idle';
      return;
    }
    attempt.state = 'stayed';
    setHelp(true);
    track('wallet_no_leave', 'preview_report');
  }, [wechat]);

  const beginWallet = useCallback((mobile = true, launch?: () => void) => {
    window.clearTimeout(timer.current);
    const attempt: Visit = { state:'opening' };
    visit.current = attempt;
    // A delayed response can outlive the original tap. Still try the link
    // immediately, keeping the real anchor accessible for a fresh gesture.
    const tap = !!launch && mobile && meta && navigator.userActivation?.isActive === false;
    setNeedsTap(tap);
    if (mobile) {
      if (!tap) timer.current = window.setTimeout(() => stayed(attempt), meta ? 2600 : 1500);
    } else {
      timer.current = window.setTimeout(() => {
        if (attempt.state === 'opening') attempt.state = 'idle';
      }, 2500);
    }
    try {
      launch?.();
    } finally {
      // Do not put storage writes or the analytics beacon ahead of navigation.
      if (launch) track('open_cashier', 'preview_report');
      if (mobile) track(wechat ? 'wallet_attempt_wechat' : 'wallet_attempt', 'preview_report');
      flushOnLeave();
    }
  }, [stayed, wechat, meta]);

  const blocked = () => {
    window.clearTimeout(timer.current);
    setNeedsTap(false);
    stayed(visit.current);
  };

  // Keep the copy instructions visible while the user switches to the system browser.
  function copying() {
    window.clearTimeout(timer.current);
    setNeedsTap(false);
    visit.current = { state: 'idle' };
  }

  const returned = useCallback(() => {
    // A persisted pageshow can be the first lifecycle event delivered by a WebView.
    if (visit.current.state === 'opening') onDeparture();
    window.clearTimeout(timer.current);
    visit.current = { state: 'returned' };
    setHelp(false);
    setNeedsTap(false);
    track('wallet_page_return', 'preview_report');
  }, [onDeparture]);

  useEffect(() => {
    const leave = () => {
      const current = visit.current;
      if (current.state !== 'opening' && current.state !== 'stayed' && current.state !== 'assisted') return;
      // A no-leave offer already consumed this attempt. Only another tap starts a new one.
      if (current.state !== 'assisted') onDeparture();
      window.clearTimeout(timer.current);
      current.state = 'away';
      setHelp(false);
      setNeedsTap(false);
      track('wallet_page_hide', 'preview_report');
    };
    const onVisibility = () => { if (document.hidden) leave(); };
    const onBlur = () => {
      if (visit.current.state === 'opening' || visit.current.state === 'stayed') visit.current.blurred = true;
    };
    window.addEventListener('blur', onBlur);
    window.addEventListener('pagehide', leave);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.clearTimeout(timer.current);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('pagehide', leave);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [onDeparture]);

  return { visit, help, needsTap, wechat, resetLaunch, beginWallet, blocked, copying, returned };
}
