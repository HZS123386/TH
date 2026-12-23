import { ArrowDown, ArrowUp, ArrowUpRight, List, PencilLine, Sparkle, Stars } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { bookSections, birthLine, chapterSubtitle, coverKeys, pageNote, transitTimeline, wheelSvg,
  type BookReport, type RelationshipBook } from '../pdf/relationshipBook';

type Props = {report: BookReport; book: RelationshipBook; reportId?: string; children?: ReactNode; onHome?: () => void};
const copy = {
  th: {start: 'เริ่มอ่านรายงาน', top: 'กลับด้านบน', home: 'กลับหน้าแรก', note: 'บันทึกนี้เก็บไว้ในแท็บนี้เท่านั้น'},
  'zh-CN': {start: '开始阅读', top: '回到顶部', home: '返回首页', note: '填写内容仅保存在当前标签页。'},
};

function BookIndex({book}: {book: RelationshipBook}) {
  const [active, setActive] = useState('');
  const directory = [...book.sections, {key: 'appendix', title: book.labels.sections.appendix}];
  useEffect(() => {
    const chapters = Array.from(document.querySelectorAll<HTMLElement>('.book-chapter'));
    const update = () => {
      const cutoff = window.innerHeight * .3;
      setActive(chapters.find(chapter => {
        const bounds = chapter.getBoundingClientRect();
        return bounds.top <= cutoff && bounds.bottom >= cutoff;
      })?.id ?? '');
    };
    update();
    window.addEventListener('scroll', update, {passive: true});
    window.addEventListener('resize', update);
    return () => {
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
    };
  }, [book]);
  return <nav id="book-index" aria-label={book.labels.contents} className="book-index" tabIndex={-1}>
    <h2 className="mb-3 flex items-center gap-2 text-2xl font-bold"><List size={21} className="text-gold" />{book.labels.contents}</h2>
    {directory.map((page, i) => <a data-btn={`chapter_${page.key}`} key={page.key} href={'#book-' + page.key}
      aria-current={active === 'book-' + page.key ? 'location' : undefined}>
      <span className="font-display text-sm tabular-nums text-gold">{String(i+1).padStart(2,'0')}</span>
      <span className="flex-1">{page.title}</span><ArrowUpRight size={15} className="text-mist" />
    </a>)}
  </nav>;
}

function Forecast({book, diagram = false}: {book: RelationshipBook; diagram?: boolean}) {
  if (!book.sky.windows.length) return null;
  return <section className="mt-7">
    <h3 className="font-semibold text-gold">{book.labels.forecast}</h3>
    {diagram && <div className="book-timeline my-4" aria-hidden="true" dangerouslySetInnerHTML={{__html: transitTimeline(book)}} />}
    <ul className="book-table">
      {book.sky.windows.map((w, i) => <li className="grid grid-cols-[1fr_auto] gap-x-4 sm:grid-cols-[auto_1fr_auto]" key={i}>
        <time className="col-span-full text-sm text-mist tabular-nums sm:col-auto" dateTime={w.utc}>{w.utc.replace('T', ' ')}</time>
        <span>{w.label}</span><span className="text-gold tabular-nums">{w.orb.toFixed(2)}°</span>
      </li>)}
    </ul>
  </section>;
}

function Worksheet({book, section, reportId, hint}: {
  book: RelationshipBook; section: RelationshipBook['sections'][number]; reportId?: string; hint: string;
}) {
  const storageKey = 'lunamu-notes-' + reportId + '-' + section.key;
  const [values, setValues] = useState<string[]>(() => {
    if (!reportId) return [];
    try {
      const saved = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
      if (Array.isArray(saved)) return saved;
    } catch { /* Notes remain editable without browser storage. */ }
    return [];
  });
  function change(index: number, value: string) {
    const next = [...values];
    next[index] = value;
    setValues(next);
    try { sessionStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* Current view only. */ }
  }
  const journal = section.key === 'journal';
  const fields = book.labels.worksheets[section.key];
  if (!journal && !fields) return null;
  const labels = book.labels;
  return <section className="book-worksheet">
    <h3 className="flex items-center gap-2 text-lg font-bold text-cream">
      <PencilLine size={18} className="text-gold" />{journal ? labels.score : labels.worksheet}
    </h3>
    {journal ? <>
      <p className="mt-2 text-sm leading-6 text-mist">{labels.scoring}</p>
      {labels.checks.map((check, i) => <div key={check} role="group" aria-label={check}
        className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-white/10 pt-4">
        <span className="min-w-40 flex-1 text-sm">{check}</span>
        {!reportId ? <span>____ / 2</span> : <div className="flex gap-1.5">{['0','1','2'].map(value =>
          <button data-btn="book_score" key={value} type="button" aria-pressed={values[i] === value}
            onClick={() => change(i, values[i] === value ? '' : value)}
            className="size-10 rounded-full border border-white/20 font-display aria-pressed:border-acid aria-pressed:bg-acid aria-pressed:text-ink">{value}</button>)}</div>}
      </div>)}
    </> : fields?.map((name, i) =>
      <label key={name} className="mt-4 block text-sm text-mist">{name}
        {reportId && <textarea data-btn="note_focus" rows={2} value={values[i] ?? ''} onChange={e => change(i,e.currentTarget.value)}
          className="mt-1 block w-full rounded-lg border border-white/15 bg-ink/65 px-3 py-2 text-base text-cream" />}
      </label>)}
    {reportId && <p className="mt-4 text-xs text-mist">{hint}</p>}
  </section>;
}

export function RelationshipBookReading({report, book, reportId, children, onHome}: Props) {
  const {labels, sky} = book;
  const language = report.input.profile.language === 'th' ? 'th' : 'zh-CN';
  const text = copy[language];
  const chart = wheelSvg(book, report.input.profile.language, report.chart, !!reportId);
  const sections = bookSections(book.sections);
  const indexLink = <a data-btn="book_index" href="#book-index" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-gold">
    <List size={16} />{labels.contents}
  </a>;
  return <article className="book-reading route-enter mx-auto max-w-5xl pb-14" lang={language} aria-labelledby="page-title">
    <header className="book-cover">
      <div className="book-intro">
        <p className="flex items-center justify-center gap-2 text-sm font-semibold text-gold lg:justify-start">
          <Sparkle size={15} fill="currentColor" />{labels.name}
        </p>
        <h1 id="page-title" tabIndex={-1}>{book.title}</h1>
        <p className="text-sm leading-6 text-mist sm:text-base">{birthLine(report, book)}</p>
        <a data-btn="book_start" href={'#book-'+sections[0]?.key} className="button button--primary mt-6">{text.start}<ArrowDown size={17} /></a>
      </div>
      <figure className="book-wheel">
        <div role="img" aria-label={labels.wheel} dangerouslySetInnerHTML={{__html: chart}} />
        <figcaption className="text-center text-sm text-mist">{sky.known ? labels.wheel : labels.unknown}</figcaption>
      </figure>
      <section className="book-keys">
        <h2 className="mb-2 font-semibold text-gold">{labels.chartKeys}</h2>
        <dl className="grid grid-cols-2 gap-x-5">
          {coverKeys(book).map(([name, position]) => <div key={name} className="border-t border-gold/20 py-3">
            <dt className="text-xs text-mist">{name}</dt>
            <dd className="mt-1 text-sm font-semibold text-cream sm:text-base">{position}</dd>
          </div>)}
        </dl>
      </section>
    </header>
    <div className="book-layout">
      <BookIndex book={book} />
      <div className="min-w-0">
        {sections.map((page, i) => {
          const note = pageNote(book, page.key);
          return <section key={page.key} id={'book-'+page.key} tabIndex={-1} className="book-chapter">
            <div className="flex items-center justify-between">
              <span className="book-numeral">{String(i+1).padStart(2,'0')}</span>{indexLink}
            </div>
            <h2>{page.title}</h2>
            <p className="mt-2 text-mist">{chapterSubtitle(page.key,report.input.profile.language)}</p>
            {page.key === 'future' && sky.period.length > 0 && <p className="mt-2 font-display text-sm text-gold">{sky.period.join(' — ')}</p>}
            {page.items.map((item, n) => <div key={n} className="book-answer">
              <h3>{item.question}</h3>
              <p className="mt-3 whitespace-pre-line">{item.text}</p>
              {item.evidence.length > 0 && <p className="book-evidence">
                <Stars size={15} className="mt-1 shrink-0" aria-hidden="true" />
                <span><strong>{labels.evidence}</strong> · {item.evidence.join(' / ')}</span>
              </p>}
            </div>)}
            {note && <aside className="book-note">{note}</aside>}
            {page.key === 'future' && <Forecast book={book} diagram />}
            <Worksheet book={book} section={page} reportId={reportId} hint={text.note} />
          </section>;
        })}
        <section className="book-chapter" id="book-appendix" tabIndex={-1}>
          <div className="flex items-center justify-between"><Sparkle className="text-gold" />{indexLink}</div>
          <h2>{labels.sections.appendix}</h2>
          <p className="mt-4">{birthLine(report, book)}</p>
          <p className="mt-1 text-sm text-mist">{[sky.zone,sky.utc,sky.coordinates].filter(Boolean).join(' · ')}</p>
          <table className="book-table w-full text-sm">
            <tbody>{[...sky.points,...sky.houses].map((point, i) => <tr key={i}>
              <th scope="row" className="text-start font-medium text-gold">{point.name}</th>
              <td>{point.position}</td><td className="text-end text-mist">{'house' in point ? point.house : ''}</td>
            </tr>)}</tbody>
          </table>
          {sky.aspects.length > 0 && <>
            <h3 className="mt-7 font-semibold text-gold">{labels.aspects}</h3>
            <ul className="book-table">{sky.aspects.map((aspect, i) => <li key={i}>{aspect.label}</li>)}</ul>
          </>}
          <Forecast book={book} />
        </section>
        {onHome && <footer className="grid gap-8 border-t border-gold/25 pt-8">
          {children}
          <div className="flex items-center justify-center gap-6">
            <a data-btn="book_top" className="inline-flex min-h-11 items-center gap-2 text-gold" href="#page-title"><ArrowUp size={16} />{text.top}</a>
            <button data-btn="book_home" type="button" className="button button--quiet" onClick={onHome}>{text.home}</button>
          </div>
        </footer>}
      </div>
    </div>
  </article>;
}
