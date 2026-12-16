import { X } from 'lucide-react';
import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { visualBounds } from './browser';

interface RitualDialogProps {
  titleId: string;
  className?: string;
  closeAction?: 'close_guide' | 'close_line_offer';
  returnFocus?: HTMLElement | null;
  onDismiss: () => void;
  children: (close: (afterClose?: () => void) => void) => ReactNode;
}

export function RitualDialog({ titleId, className = '', closeAction = 'close_guide', returnFocus, onDismiss, children }: RitualDialogProps) {
  const layer = useRef<HTMLDivElement>(null);
  const element = useRef<HTMLDialogElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>();
  const fallback = useRef(false);

  useLayoutEffect(() => {
    const dialog = element.current;
    const overlay = layer.current;
    if (!dialog || !overlay) return;
    const previousFocus = returnFocus ?? document.activeElement;
    const root = document.getElementById('root');
    const previousHidden = root?.getAttribute('aria-hidden');
    const wasInert = root?.hasAttribute('inert');
    let frame = 0;

    function resize() {
      const { height, top, bottom } = visualBounds();
      overlay?.style.setProperty('--dialog-viewport-height', `${height}px`);
      overlay?.style.setProperty('--dialog-viewport-top', `${top}px`);
      overlay?.style.setProperty('--dialog-viewport-bottom', `${bottom}px`);
    }

    function onViewportChange() {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(resize);
    }

    document.documentElement.classList.add('ritual-open');
    resize();
    const viewport = window.visualViewport;
    viewport?.addEventListener('resize', onViewportChange);
    viewport?.addEventListener('scroll', onViewportChange);
    window.addEventListener('resize', onViewportChange);
    window.addEventListener('pageshow', onViewportChange);

    let native = false;
    try {
      dialog.showModal?.();
      native = dialog.hasAttribute('open');
    } catch { /* The same dialog can open without the native API. */ }

    fallback.current = !native;
    if (fallback.current) {
      overlay.classList.add('is-fallback');
      dialog.setAttribute('open', '');
      closeButton.current?.focus({ preventScroll: true });
      root?.setAttribute('inert', '');
      root?.setAttribute('aria-hidden', 'true');
    }

    return () => {
      window.clearTimeout(timer.current);
      timer.current = undefined;
      window.cancelAnimationFrame(frame);
      viewport?.removeEventListener('resize', onViewportChange);
      viewport?.removeEventListener('scroll', onViewportChange);
      window.removeEventListener('resize', onViewportChange);
      window.removeEventListener('pageshow', onViewportChange);
      document.documentElement.classList.remove('ritual-open');
      if (native) {
        dialog.close();
      } else {
        overlay.classList.remove('is-fallback');
        dialog.removeAttribute('open');
        if (!wasInert) root?.removeAttribute('inert');
        if (previousHidden == null) root?.removeAttribute('aria-hidden');
        else root?.setAttribute('aria-hidden', previousHidden);
      }
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, [returnFocus]);

  function close(afterClose?: () => void) {
    if (timer.current !== undefined) return;
    const duration = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : 170;
    element.current?.classList.add('is-closing');
    if (fallback.current) layer.current?.classList.add('is-closing');
    timer.current = window.setTimeout(() => {
      onDismiss();
      afterClose?.();
    }, duration);
  }

  function handleKey(event: KeyboardEvent<HTMLDialogElement>) {
    if (!fallback.current) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    }
    if (event.key !== 'Tab') return;

    const targets = [...event.currentTarget.querySelectorAll<HTMLElement>('a[href],button,input,textarea,select,[tabindex]')]
      .filter((item) => item.tabIndex >= 0 && !item.matches(':disabled') && item.getClientRects().length);
    const first = targets[0];
    const last = targets[targets.length - 1];
    const boundary = event.shiftKey ? first : last;
    if (document.activeElement === boundary) {
      event.preventDefault();
      (event.shiftKey ? last : first)?.focus();
    }
  }

  return createPortal(
    <div
      ref={layer}
      className="ritual-layer"
      onClick={(event) => { if (fallback.current && event.target === event.currentTarget) close(); }}
    >
      <dialog
        ref={element}
        className={`ritual-dialog ${className}`}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onCancel={(event) => { event.preventDefault(); close(); }}
        onKeyDown={handleKey}
        onClick={(event) => { if (event.currentTarget === event.target) close(); }}
      >
        <div className="dialog-content relative">
          <button ref={closeButton} type="button" data-track={closeAction} data-page={closeAction === 'close_guide' ? 'guide' : 'preview_report'}
            onClick={() => close()} className="dialog-close" aria-label="关闭">
            <X size={21} strokeWidth={1.55} aria-hidden="true" />
          </button>
          <div className="dialog-scroll">{children(close)}</div>
        </div>
      </dialog>
    </div>,
    document.body,
  );
}
