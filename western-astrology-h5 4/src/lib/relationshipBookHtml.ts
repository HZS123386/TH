import type {LifeReport} from "./lifeReport";
import {birthLine, bookPages, chartCaption, coverKeys, curveSvg, escapeMarkup as e, pageNote, wheelSvg, type RelationshipBook} from "./relationshipBook";

export function relationshipBookMarkup(report: LifeReport, book: RelationshipBook) {
  const l=book.labels, sky=book.sky;
  const table=(rows: string[][]) => '<table><tbody>'+rows.map(row=>'<tr>'+row.map(s=>'<td>'+e(s)+'</td>').join('')+'</tr>').join('')+'</tbody></table>';
  const directory=[...book.sections.map(s=>({key:s.key,title:s.title})),{key:"appendix",title:l.sections.appendix}];
  const heading=(id:string,title:string) => '<h2 id="book-'+e(id)+'">'+e(title)+'</h2>';
  const cover='<header><div class="book-mast"><b>✦ FATE</b><span>'+e(l.name)+'</span><span>'+e(book.writer)+'</span></div><h1>'+e(book.title)+'</h1><p>'+e(birthLine(report,book))+'</p></header>'
    +'<div class="book-chart"><figure>'+wheelSvg(book,report.input.profile.language)+'<figcaption>'+e(sky.known?chartCaption(book):l.unknown)+'</figcaption></figure>'
    +'<div><h3>'+e(l.chartKeys)+'</h3>'+table(coverKeys(book))+'</div></div>'
    +'<nav aria-label="'+e(l.contents)+'">'+directory.map(s=>'<a href="#book-'+e(s.key)+'">'+e(s.title)+'</a>').join('')+'</nav>';
  const chapters=bookPages(book).map(s=>{
    const note=pageNote(book,s.anchor);
    const questions=s.items.map(q=>'<div class="book-question"><h3>'+e(q.question)+'</h3><p>'+e(q.text)+'</p><small><b>'+e(l.evidence)+'</b>　'+q.evidence.map(e).join('　/　')+'</small></div>').join('');
    const trends=s.key==="future" && sky.windows.length ? '<div class="book-curves">'+sky.windows.map(w=>'<figure><figcaption>'+e(w.date+' · '+w.label)+'</figcaption>'+curveSvg(w)+'</figure>').join('')+'</div>' : '';
    const fields=l.worksheets[s.key];
    const worksheet=fields ? '<aside><b>'+e(l.worksheet)+'</b>'+fields.map(f=>'<p class="book-line">'+e(f)+'</p>').join('')+'</aside>':'';
    const score=s.key==="journal"?'<aside><h3>'+e(l.score)+'</h3><p>'+e(l.scoring)+'</p>'+l.checks.map(v=>'<p class="book-line">'+e(v)+'　____ / 2</p>').join('')+'</aside>':'';
    return '<section>'+heading(s.anchor,s.title)+(s.key==='future'?'<p>'+e(sky.period.join(' — '))+'</p>':'')+questions+(note?'<aside>'+e(note)+'</aside>':'')+trends+worksheet+score+'</section>';
  }).join('');
  const appendix='<section>'+heading('appendix',l.sections.appendix)+'<p>'+e([birthLine(report,book),sky.zone,sky.utc,sky.coordinates].filter(Boolean).join(' · '))+'</p>'
    +'<div class="book-tables">'+table(sky.points.map(p=>[p.name,p.position,p.house]))+(sky.known?table(sky.houses.map(h=>[h.name,h.position])):'')+'</div>'
    +(sky.aspects.length?'<h3>'+e(l.aspects)+'</h3>'+table(sky.aspects.map(a=>[a.label])):'')
    +(sky.windows.length?'<h3>'+e(l.forecast)+'</h3>'+table(sky.windows.map(w=>[w.date,w.label+' · '+w.orb+'°',w.progressedDate+' · '+l.progressed+' · '+w.progressed])):'')
    +(sky.sensitivity?'<p>'+e(sky.sensitivity)+'</p>':'')
    +'<p>'+e([chartCaption(book),sky.version,sky.windows.length?'Swiss Ephemeris · 00:00 UTC · 1 d / 365.2422 d':'',book.writer+' · '+book.model].filter(Boolean).join('　/　'))+'</p></section>';
  return '<article class="relationship-book">'+cover+chapters+appendix+'</article>';
}

export const bookStyles = `
.relationship-book { box-sizing: border-box; max-width: 820px; margin: 0 auto; padding: clamp(18px,4vw,38px); color: #302934; background: #fbfaf6; border-radius: 8px; font: 16px/1.7 system-ui,sans-serif; }
.relationship-book * { box-sizing: border-box; }
.relationship-book h1, .relationship-book h2, .relationship-book h3 { color: #302934; line-height: 1.35; margin: .5em 0; }
.relationship-book h1 {font-size:clamp(25px,5vw,37px);}
.relationship-book h2 {font-size:clamp(23px,4vw,29px);scroll-margin-top:20px;}
.relationship-book h3 {font-size:1.08em;}
.relationship-book p {margin:.5em 0 1em;color:inherit;}
.relationship-book .book-mast {display:flex;gap:12px;align-items:baseline;border-bottom:1px solid #d7cab8;padding-bottom:12px;margin-bottom:22px;font-size:.85em;}
.relationship-book .book-mast b {color:#886631;letter-spacing:.12em;}
.relationship-book .book-mast span:last-child {margin-inline-start:auto;color:#365d55;}
.relationship-book .book-chart,.relationship-book .book-tables,.relationship-book .book-curves {display:grid;grid-template-columns:minmax(0,1.35fr) minmax(0,1fr);gap:14px;align-items:start;}
.relationship-book figure {margin:0;text-align:center;}
.relationship-book svg {display:block;width:100%;height:auto;}
.relationship-book figcaption,.relationship-book small {font-size:.8em;color:#49665d;}
.relationship-book small {display:block;border-inline-start:2px solid #aa8656;padding-inline-start:8px;}
.relationship-book nav {display:flex;flex-wrap:wrap;gap:.6em 1.2em;border-block:1px solid #d8ccbc;margin:20px 0;padding:16px 0;}
.relationship-book nav a {color:#3b655b;text-decoration:underline;text-underline-offset:3px;}
.relationship-book section {padding-block:14px;border-bottom:1px solid #d8ccbc;}
.relationship-book .book-question {padding:12px 0 17px;}
.relationship-book .book-question + .book-question {border-top:1px solid #e5ded5;}
.relationship-book table {width:100%;border-collapse:collapse;font-size:.85em;}
.relationship-book td {padding:6px 3px;text-align:start;border-bottom:1px solid #e1dbd0;}
.relationship-book aside {background:#eaf0eb;color:#355c52;padding:12px 15px;margin:16px 0;font-size:.92em;}
.relationship-book .book-line {border-bottom:1px solid #b9c6bd;padding-bottom:5px;}
@media(max-width:560px) {
  .relationship-book .book-chart,.relationship-book .book-tables,.relationship-book .book-curves {grid-template-columns:1fr;}
  .relationship-book .book-chart figure {width:100%;max-width:350px;margin:auto;}
}
`;
