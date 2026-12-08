import { bookSections, birthLine, coverKeys, transitTimeline, wheelSvg, type BookReport, type RelationshipBook } from '../pdf/relationshipBook';

export function RelationshipBookReading({report, book}: {report: BookReport; book: RelationshipBook}) {
  const {labels, sky} = book;
  const chart = wheelSvg(book, report.input.profile.language, report.chart);
  return <article className="book-reading space-y-6">
    <header>
      <p className="text-sm font-semibold text-gold">{labels.name}</p>
      <h2 className="report-detail-title">{book.title}</h2>
      <p className="reading-body">{birthLine(report, book)}</p>
    </header>
    <figure>
      <div className="mx-auto max-w-xs [&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{__html: chart}} />
      <figcaption className="text-center text-sm">{sky.known ? labels.wheel : labels.unknown}</figcaption>
    </figure>
    <dl className="grid grid-cols-2 gap-3 text-sm">
      {coverKeys(book).map(([name, position])=><div key={name}><dt className="font-bold">{name}</dt><dd>{position}</dd></div>)}
    </dl>
    {bookSections(book.sections).map(page=><section className="report-detail-section" key={page.key}>
      <h3 className="report-detail-title">{page.title}</h3>
      {page.items.map(item=><div key={item.question} className="my-4">
        <h4 className="font-bold">{item.question}</h4>
        <p className="reading-body mt-2">{item.text}</p>
        <small className="mt-2 block text-gold">{labels.evidence} · {item.evidence.join(' / ')}</small>
      </div>)}
      {page.key === 'future' && sky.windows.length > 0 && <figure>
        <div className="[&>svg]:h-auto [&>svg]:w-full" dangerouslySetInnerHTML={{__html: transitTimeline(book)}} />
        <figcaption>{sky.windows.map(w=><p key={w.utc}>{w.utc} · {w.label} · {w.orb.toFixed(2)}°</p>)}</figcaption>
      </figure>}
      {labels.worksheets[page.key]?.map(field=><p className="my-3 border-b pb-2 text-sm" key={field}>{field}</p>)}
      {page.key === 'journal' && <div><h4>{labels.score}</h4><p>{labels.scoring}</p>
        {labels.checks.map(check=><p key={check}>{check}　____ / 2</p>)}</div>}
    </section>)}
    <section className="report-detail-section">
      <h3 className="report-detail-title">{labels.sections.appendix}</h3>
      <p>{[sky.zone,sky.utc,sky.coordinates].filter(Boolean).join(' · ')}</p>
      <table className="my-3 w-full text-start text-sm"><tbody>
        {[...sky.points,...sky.houses].map(point=><tr key={point.name}><th scope="row" className="text-start">{point.name}</th>
          <td>{point.position}</td><td>{'house' in point ? point.house : ''}</td></tr>)}
      </tbody></table>
      <h4>{labels.aspects}</h4>{sky.aspects.map(aspect=><p key={aspect.label}>{aspect.label}</p>)}
    </section>
  </article>;
}
