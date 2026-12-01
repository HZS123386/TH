import { useEffect, useRef, useState } from 'react';

declare global {
  interface Navigator {
    globalPrivacyControl?: boolean;
  }
  interface Window {
    TarotPixel?: { id: string; retryPageView?: () => Promise<boolean> };
    fbq?: ((...args: unknown[]) => void) & {
      callMethod?: (...args: unknown[]) => void;
      queue?: unknown[][];
      push?: unknown;
      loaded?: boolean;
      version?: string;
      disablePushState?: boolean;
    };
    _fbq?: Window['fbq'];
  }
}

const pixelId = '4517930138423951';
type Pixel = NonNullable<Window['fbq']>;

function startPixel() {
  if (navigator.globalPrivacyControl === true || navigator.doNotTrack === '1') return;
  let initialized = false;
  let scriptLoad: Promise<boolean> | undefined;
  const init = () => {
    if (initialized) return;
    if (!window.fbq) {
      const fbq = function (...args: unknown[]) {
        if (fbq.callMethod) fbq.callMethod(...args);
        else fbq.queue!.push(args);
      } as Pixel;
      fbq.push = fbq;
      fbq.loaded = true;
      fbq.version = '2.0';
      fbq.queue = [];
      window.fbq = window._fbq = fbq;
    }
    window.fbq!.disablePushState = true;
    window.fbq!('set', 'autoConfig', false, pixelId);
    window.fbq!('init', pixelId);
    initialized = true;
  };
  const load = () => {
    init();
    if (typeof window.fbq!.callMethod === 'function') return Promise.resolve(true);
    if (scriptLoad) return scriptLoad;
    scriptLoad = new Promise(resolve => {
      const script = document.createElement('script');
      const finish = (ready: boolean) => {
        window.clearTimeout(timer);
        script.onload = script.onerror = null;
        if (!ready) script.remove();
        scriptLoad = undefined;
        resolve(ready);
      };
      const timer = window.setTimeout(() => finish(false), 8000);
      script.async = true;
      script.src = 'https://connect.facebook.net/en_US/fbevents.js';
      script.onload = () => finish(typeof window.fbq!.callMethod === 'function');
      script.onerror = () => finish(false);
      document.head.append(script);
    });
    return scriptLoad;
  };
  window.TarotPixel = { id: pixelId, retryPageView: load };
  if (!location.hash || location.hash === '#home') {
    void load();
    window.fbq!('track', 'PageView');
  }
}

export function TarotApp() {
  const started = useRef(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    startPixel();
    const runtime = document.createElement('script');
    runtime.src = `${import.meta.env.BASE_URL}tarot-runtime.js`;
    runtime.async = true;
    runtime.onload = () => {
      document.documentElement.dataset.reactTarot = 'ready';
      performance.mark?.('fate-tarot-ready');
    };
    runtime.onerror = () => setFailed(true);
    document.body.append(runtime);
    return () => runtime.remove();
  }, []);

  return <div className="relative min-h-screen">
    <a className="sr-only skip-link" href="#app">跳至内容 / ข้ามไปเนื้อหา</a>
    <header className="site-header" id="site-header" />
    <main id="app" tabIndex={-1} />
    <div id="modal-root" />
    <div id="toast" role="status" aria-live="polite" />
    {failed && <section className="fixed inset-0 z-[100] grid place-content-center bg-[#171222] p-6 text-center text-[#e7c998]" role="alert">
      <h1 className="text-xl font-semibold">FATE</h1>
      <p className="mt-3 text-sm">页面加载失败 / โหลดหน้าไม่สำเร็จ</p>
      <button className="mt-5 rounded-full border border-[#e7c998]/50 px-6 py-3" onClick={() => location.reload()}>
        重新加载 / โหลดใหม่
      </button>
    </section>}
  </div>;
}
