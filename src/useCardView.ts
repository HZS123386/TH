import { useEffect, useRef } from 'react';
import { trackUi } from './campaign';

// A long report can mount the CTA far below the fold. Count only a visible card.
export function useCardView<T extends HTMLElement>(event: 'line_card_seen' | 'paywall_seen') {
  const ref = useRef<T>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node) return;
    const dispose = () => {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', show);
      window.removeEventListener('scroll', show);
      window.removeEventListener('resize', show);
    };
    function show() {
      if (!node || document.hidden) return;
      const bounds = node.getBoundingClientRect();
      if (bounds.height > 0 && bounds.bottom > 0 && bounds.top < window.innerHeight) {
        trackUi(event);
        dispose();
      }
    }
    const observer = typeof IntersectionObserver === 'function' ? new IntersectionObserver(show) : null;
    document.addEventListener('visibilitychange', show);
    if (observer) observer.observe(node);
    else {
      window.addEventListener('scroll', show, { passive: true });
      window.addEventListener('resize', show);
      show();
    }
    return dispose;
  }, [event]);
  return ref;
}
