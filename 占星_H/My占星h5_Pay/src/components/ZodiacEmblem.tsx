import emblems from '../assets/zodiac-nebula.webp';

export function ZodiacEmblem({ glyph }: { glyph: string }) {
  // The contact sheet follows the twelve consecutive Unicode zodiac glyphs, starting at Aries.
  const tile = (glyph.codePointAt(0) ?? 0x2648) - 0x2648;
  const column = tile % 3;
  const row = Math.floor(tile / 3);

  return <span className="zodiac-emblem" aria-hidden="true" style={{
    backgroundImage: 'url(' + emblems + ')',
    backgroundPosition: (column * 50) + '% ' + (row * 100 / 3) + '%',
  }} />;
}
