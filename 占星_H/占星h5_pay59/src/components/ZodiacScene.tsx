import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { ZodiacEmblem } from './ZodiacEmblem';

const DUST = Array.from({ length: 14 }, (_, index) => {
  const angle = index * Math.PI * 2 / 14;
  const radius = index % 2 ? 26 : 34;
  return {
    left: `${50 + Math.cos(angle) * radius}%`,
    top: `${44 + Math.sin(angle) * radius * .85}%`,
    '--dust-x': `${Math.cos(angle) * 1.7}rem`,
    '--dust-y': `${Math.sin(angle) * 1.7}rem`,
    '--dust-delay': `${(index % 5) * 65 + 160}ms`,
  } as CSSProperties;
});

export function ZodiacScene({ glyph }: { glyph: string }) {
  const scene = useRef<HTMLSpanElement>(null);
  const [revealed, setRevealed] = useState(false);

  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches || !('IntersectionObserver' in window)) {
      setRevealed(true);
      return;
    }
    // Wait for the mobile illustration to enter view, then play once for this zodiac.
    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && entry.intersectionRatio >= .2) {
        setRevealed(true);
        observer.disconnect();
      }
    }, { threshold: .2 });
    if (scene.current) observer.observe(scene.current);
    return () => observer.disconnect();
  }, []);

  return (
    <span ref={scene} className="zodiac-scene pointer-events-none absolute inset-0 block select-none"
      data-glyph={glyph} data-revealed={revealed} aria-hidden="true">
      <span className="zodiac-sky" />
      <span className="zodiac-arrival-bloom" />
      <span className="zodiac-arrival-light" />
      <span className="zodiac-feature"><ZodiacEmblem glyph={glyph} /></span>
      <span className="zodiac-arrival-dust absolute inset-0">
        {DUST.map((style, index) => <i key={index} style={style} />)}
      </span>
    </span>
  );
}
