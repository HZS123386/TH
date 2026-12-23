import { hasBook, localizeLot } from './localizedLot';
import { lotNumber, lots, type Lot } from './fortune';

export const catalogHref = '#/lots';
export type Page = 'home' | 'catalog' | Lot;

export function pageForHash(hash: string): Page {
  if (hash !== catalogHref && !hash.startsWith(catalogHref + '/')) return 'home';
  const id = hash.slice(catalogHref.length + 1);
  return lots.find(lot => String(lot.number) === id) ?? 'catalog';
}

export function findLots(query: string, grade: string) {
  const normalize = (s: string) => s.normalize('NFKC').toLowerCase().replace(/\s/g, '').replace(/[๐-๙]/g, d => String(d.charCodeAt(0) - 0x0e50));
  const term = normalize(query).replace(/^(?:ใบที่|ใบ|no\.?|#)(?=\d+$)/, '');
  const number = term.match(/^第?(\d+|[一二三四五六七八九十百]+)[签籤]?$/)?.[1];
  return lots.filter(lot => {
    if (grade && grade !== lot.grade) return false;
    if (!term) return true;
    if (number) return lot.number === Number(number) || lotNumber(lot.number) === number;
    return (['zh', 'th', 'en'] as const).some(language => {
      if (!hasBook(language)) return false;
      const item = localizeLot(lot, language);
      return normalize(item.title).includes(term) || item.poem.some(line => normalize(line).includes(term));
    });
  });
}
