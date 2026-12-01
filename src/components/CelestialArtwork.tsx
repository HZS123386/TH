import { Plus, Sparkle } from 'lucide-react';
import { useId, useState } from 'react';
import type { CSSProperties } from 'react';
import type { Language, Localized } from '../language';
import { ZodiacScene } from './ZodiacScene';

type ImageArtwork = { image: { src: string; alt: Localized<string> }; zodiacGlyph?: never };

type Artwork =
  | ImageArtwork
  | { image?: never; zodiacGlyph: string };

type Props = {
  language: Language;
  tint?: string;
  hue?: number;
} & (
  | ({ variant: 'hero'; prompt?: never; note?: never } & ImageArtwork)
  | ({ variant?: 'step' | 'report'; prompt: string; note?: string } & Artwork)
);

export function CelestialArtwork({ language, image, zodiacGlyph, prompt, note, variant = 'step', tint, hue = 0 }: Props) {
  const [expanded, setExpanded] = useState(false);
  const noteId = useId();
  const style = { '--art-tint': tint, '--art-hue': `${hue}deg` } as CSSProperties;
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
          <button className="celestial-interaction" type="button" aria-label={prompt}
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
