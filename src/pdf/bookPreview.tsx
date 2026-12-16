import {renderToStaticMarkup} from 'react-dom/server';
import {RelationshipBookReading} from '../components/RelationshipBookReading';
import {fullRelationshipBook, type BookReport} from './relationshipBook';

export function renderBookPreview(report: BookReport) {
  const book = fullRelationshipBook(report);
  if (!book) throw new Error('PDF_report_unavailable');
  const markup = renderToStaticMarkup(<RelationshipBookReading report={report} book={book} />);
  return '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>' +
    'body{margin:0;background:#fbfaf6;color:#332839;font:16px/1.7 system-ui,sans-serif}.book-reading{max-width:760px;margin:auto;padding:clamp(16px,4vw,36px)}' +
    'h2,h3,h4{line-height:1.35}header,section{border-bottom:1px solid #d7cbbb;padding-bottom:16px}section{padding-top:18px}small,dt,figcaption{color:#654970}' +
    'figure{margin:14px auto;text-align:center}figure svg{display:block;max-width:100%;height:auto;margin:auto}dl{display:grid;grid-template-columns:1fr 1fr;gap:9px}dd{margin:0}' +
    'a{color:#654970}nav a,label{display:block;padding:6px 0}nav span{margin-right:10px}svg{max-width:100%;vertical-align:middle}' +
    '.book-table time,.book-table span{margin-right:12px}.book-worksheet span+span{margin-left:12px}' +
    'table{width:100%;border-collapse:collapse}th,td{padding:3px;text-align:start;border-bottom:1px solid #ded5c9}</style>' + markup;
}
