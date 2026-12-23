import type { ContentText } from 'pdfmake/interfaces';
import { fullRelationshipBook, type BookReport } from './relationshipBook';
import { relationshipPdf } from './relationshipBookPdf';

const words = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('th', { granularity: 'word' }) : undefined;
function textRuns(value: string, bold = false): ContentText[] {
  return (value.match(/[\u0e00-\u0e7f]+|[^\u0e00-\u0e7f]+/gu) || []).map(part => {
    if (!/[\u0e00-\u0e7f]/u.test(part)) return {text: part, font: 'NotoChinese', bold};
    const segments = words ? Array.from(words.segment(part), item => item.segment) : [part];
    return {text: segments.map(word => word.normalize('NFKD')).join('\u200b'), font: 'NotoThai', bold};
  });
}

async function loadFont(url: string) {
  const response = await fetch(url, {cache: 'force-cache'});
  if (!response.ok) throw new Error('PDF_font_unavailable');
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1]);
    reader.onerror = () => reject(new Error('PDF_font_unavailable'));
    reader.readAsDataURL(blob);
  });
}

async function loadEngine() {
  const fontPath = new URL(import.meta.url).pathname.startsWith('/zxpay/') ? '/zxpay/report-fonts/' : '/zx/report-fonts/';
  const [{default: pdf}, chinese, thai, chineseBold, thaiBold] = await Promise.all([
    import('pdfmake/build/pdfmake'), loadFont('/thai-landing/fonts/pdf/NotoSansSC-Regular.ttf'),
    loadFont('/thai-landing/fonts/pdf/NotoSansThai-Regular.ttf'), loadFont(fontPath + 'NotoSansSC-Bold.ttf'),
    loadFont(fontPath + 'NotoSansThai-Bold.ttf'),
  ]);
  pdf.addVirtualFileSystem({'Chinese.ttf': chinese, 'Thai.ttf': thai, 'ChineseBold.ttf': chineseBold, 'ThaiBold.ttf': thaiBold});
  pdf.addFonts(Object.fromEntries([['NotoChinese','Chinese.ttf','ChineseBold.ttf'], ['NotoThai','Thai.ttf','ThaiBold.ttf']].map(([family, file, heavier]) =>
    [family,{normal:file, bold:heavier, italics:file, bolditalics:heavier}])));
  return pdf;
}
let engine: ReturnType<typeof loadEngine> | undefined;

async function bookDocument(report: BookReport) {
  const book = fullRelationshipBook(report);
  if (!book) throw new Error('PDF_report_unavailable');
  engine ??= loadEngine().catch(error => { engine = undefined; throw error; });
  const pdf = await engine;
  return pdf.createPdf(relationshipPdf(report, book, textRuns));
}

export async function renderRelationshipPreview(report: BookReport) {
  const {renderBookPreview} = await import('./bookPreview');
  return renderBookPreview(report);
}

export async function exportRelationshipPdf(report: BookReport) {
  const document = await bookDocument(report);
  await document.download('LUNAMU-' + report.natal!.book!.labels.name + '-' + report.input.profile.birth_date + '.pdf');
  return 'downloaded';
}
