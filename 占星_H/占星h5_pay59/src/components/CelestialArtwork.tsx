import { Plus, Sparkle } from 'lucide-react';
import { useId, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Language, Localized } from '../language';
import { ZodiacScene } from './ZodiacScene';

type Props = {
  language: Language;
  tint?: string;
} & (
  | { variant: 'hero'; image: { src: string; alt: Localized<string> }; zodiacGlyph?: never; prompt?: never; note?: never }
  | { variant?: 'step' | 'report'; image?: never; zodiacGlyph: string; prompt: string; note?: string }
);

export function CelestialArtwork({ language, image, zodiacGlyph, prompt, note, variant = 'step', tint }: Props) {
  const [expanded, setExpanded] = useState(false);
  const noteId = useId();
  const style = { '--art-tint': tint } as CSSProperties;
  const isHero = variant === 'hero';
  const artwork = image ? (
    <img className="celestial-image" src={image.src} alt={image.alt[language]} width="1056" height="1056" decoding="async" />
  ) : (
    <ZodiacScene key={zodiacGlyph} glyph={zodiacGlyph} />
  );

  return (
    <figure className={`celestial-art celestial-art--${variant}`} data-expanded={note ? expanded : undefined}
      data-zodiac={Boolean(zodiacGlyph)} style={style}>
      <div className="celestial-halo" aria-hidden="true" />
      {isHero ? artwork : note ? (
        <>
          <button data-btn={expanded ? 'art_close' : 'art_open'} className="celestial-interaction" type="button" aria-label={prompt}
            aria-expanded={expanded} aria-controls={noteId} onClick={() => setExpanded((value) => !value)}>
            {artwork}
            <span className="celestial-trigger celestial-caption">
              <Sparkle size={16} />
              {prompt}
              <Plus className="celestial-plus" size={14} />
            </span>
          </button>
          <figcaption id={noteId} className="celestial-note" hidden={!expanded} aria-live="polite">{note}</figcaption>
        </>
      ) : (
        <>
          {artwork}
          <figcaption className="celestial-trigger celestial-caption">
            <Sparkle size={16} aria-hidden="true" />
            {prompt}
          </figcaption>
        </>
      )}
    </figure>
  );
}
