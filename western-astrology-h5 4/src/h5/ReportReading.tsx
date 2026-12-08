import {fullRelationshipBook} from '../lib/relationshipBook';
import {bookStyles, relationshipBookMarkup} from '../lib/relationshipBookHtml';
import type {LifePoint, LifeReport, LifeSummary} from '../lib/lifeReport';
import {lifeLabels, natalPreviewOpening, readingSections} from '../lib/lifeReport';
import {previewParagraphs, reportContent, reportPageCopy} from '../lib/reportContent';
import {readingCopy} from '../lib/reading';
import marriageCopy from '../../../TH/backend/content/marriage-report.json';

type ReadingProps = {report:LifeReport};

function Evidence({item, report}:{item:LifeSummary; report:LifeReport}) {
  if (!item.evidence?.length) return null;
  return <details className="report-evidence">
    <summary data-astro-button="report_evidence">{lifeLabels(report).evidence}</summary>
    {item.evidence.map((fact, i) => <p key={i}><strong>{fact.title}</strong><br/>{fact.detail}</p>)}
  </details>;
}

function Summary({item, report}:{item:LifeSummary; report:LifeReport}) {
  const labels = reportPageCopy(report.input.profile.language).report.questions;
  return <>
    {item.window && <p className="report-meta">{labels.window} · {item.window.start} – {item.window.end} ({item.window.timezone})<br/>{labels.eventDate} · {item.window.event_date}</p>}
    <p>{item.text}</p>
    <Evidence item={item} report={report}/>
  </>;
}

function Point({point, report}:{point:LifePoint; report:LifeReport}) {
  return <div className="report-inset">
    <h3>{point.title}</h3>
    <Summary item={point} report={report}/>
    {point.signals?.length ? <ul>{point.signals.map((line, i) => <li key={i}>{line}</li>)}</ul> : null}
    {point.response && <p>{point.response}</p>}
    {point.steps?.length ? <ol>{point.steps.map((line, i) => <li key={i}>{line}</li>)}</ol> : null}
    {[point.example, point.pitfall, point.check].map((line, i) => line && <p key={i}>{line}</p>)}
  </div>;
}

function PersonalPreview({report}:{report:LifeReport}) {
  const personal = report.personal;
  if (!personal) return null;
  const language = report.input.profile.language;
  const copy = reportPageCopy(language).personal;
  const planets = readingCopy(language).planets;
  const separator = language === 'zh' ? '' : ' ';
  const signs = [
    personal.sun_sign && planets.sun + separator + personal.sun_sign,
    personal.ascendant_sign && planets.ascendant + separator + personal.ascendant_sign,
  ].filter(Boolean);
  const traits = personal.traits?.length === 3 ? personal.traits : undefined;
  return <>
    {personal.relationship && <section className="report-inset report-love"><h2>{copy.relationshipTitle}</h2>
      <p>{personal.relationship.text}</p><h3>{copy.relationshipAction}</h3>
      <p>{personal.relationship.action}</p><Evidence item={{...personal.relationship,period:null}} report={report}/>
    </section>}
    {personal.free_lines.map((line, i) => <section className="report-inset" key={i}>
      <h2>{[copy.keywords, copy.traits, copy.opportunity][i]}</h2>
      {traits && i === 0 ? <>
        <h3>{signs.join(' + ')}</h3>
        <div className="report-keywords">{traits.slice(0, 2).map(trait => <span key={trait.title}>{trait.title}</span>)}</div>
        <p>{personal.free_lines[1]}</p>
      </> : traits && i === 1 ? traits.map(trait => <div key={trait.title}><h3>{trait.title}</h3><p>{trait.text}</p></div>) : <p>{line}</p>}
      {i === 2 && personal.opportunity_action && <p className="report-meta">{personal.opportunity_action}</p>}
    </section>)}
  </>;
}

function FreeReading({report}:ReadingProps) {
  const copy = reportPageCopy(report.input.profile.language);
  if (report.format === 'western-personal') return <PersonalPreview report={report}/>;
  if (report.format === 'western-compact') return <>{previewParagraphs(report).map(part =>
    <section key={part.key} className="report-inset"><h2>{part.title}</h2><Summary item={part} report={report}/></section>
  )}</>;
  const preview = report.preview;
  if (!preview) return null;
  const labels = lifeLabels(report);
  return <>
    <h2>{report.input.user_question || labels.takeaway}</h2>
    <Summary item={preview.summary} report={report}/>
    {preview.career_answer && <><h2>{labels.careerQuestionTitle || copy.topics.career.label}</h2><Summary item={preview.career_answer} report={report}/></>}
    <h2>{labels.traits}</h2>
    {preview.traits.map((point, i) => <Point point={point} report={report} key={i}/>)}
  </>;
}

function PersonalChapters({report}:ReadingProps) {
  const personal = report.personal;
  if (!personal) return null;
  const copy = reportPageCopy(report.input.profile.language);
  const names = copy.report.westernSections;
  return <>
    {personal.talent && <section className="report-section" id={personal.themes ? 'report-natal' : 'report-talent'}>
      <h2>{personal.themes ? names.natal : copy.personal.talent}</h2><p>{personal.talent.text}</p>
      {personal.themes && <h2 id="report-career">{names.career}</h2>}
      {personal.talent.directions.map((d, i) => <div key={i}><h3>{d.title}</h3><p>{d.text}</p></div>)}
    </section>}
    {personal.themes && (['wealth','love','risk'] as const).map(key => {
      const theme = personal.themes![key];
      return <section className="report-section" id={'report-' + key} key={key}>
        <h2>{names[key]}</h2><Summary item={{...theme,period:null}} report={report}/>
      </section>;
    })}
    {personal.themes && <h2 id="report-plan">{names.plan}</h2>}
    {personal.nodes.map((node, i) => <section className="report-section" id={'report-node-' + (i + 1)} key={i}>
      <h2>{node.month} · {node.theme}</h2>
      {(['benefit','caution','action'] as const).map(field => <div key={field}><h3>{copy.personal[field]}</h3><p>{node[field]}</p></div>)}
      <Evidence item={{text:'',period:null,evidence:node.evidence}} report={report}/>
    </section>)}
  </>;
}

function CompleteReading({report}:ReadingProps) {
  const copy = reportPageCopy(report.input.profile.language);
  const personal = report.format === 'western-personal';
  const sections = reportContent(report).filter(section => section.paid && section.ready);
  const contents = personal ? report.catalog : sections;
  return <>
    <details className="report-saved-free"><summary data-astro-button="report_free_toggle">{copy.report.freeTitle}</summary><FreeReading report={report}/></details>
    <nav className="report-inset" aria-label={copy.report.contents}>
      <h2>{copy.report.contents}</h2>
      <div className="report-links flex flex-wrap gap-2">{contents.map(section => <a data-astro-button={'report_toc_'+section.key} key={section.key} href={'#report-' + section.key}>{section.title}</a>)}</div>
    </nav>
    {personal ? <PersonalChapters report={report}/> : sections.map(section => <section key={section.key} className="report-section" id={'report-' + section.key}>
      <h2>{section.title}</h2>
      {section.summaries.map((item, i) => <Summary key={i} item={item} report={report}/>)}
      {section.groups.map((group, i) => <div key={i}><h3>{group.title}</h3>
        {group.entries.map(({point}, j) => <Point key={j} point={point} report={report}/>)}</div>)}
      {section.key === 'advice' && report.plan?.phases.map(phase => <div key={phase.key}>
        <h3>{phase.title}</h3><p>{phase.text}</p>
        {phase.actions.map((point, i) => <Point key={i} point={point} report={report}/>)}
      </div>)}
    </section>)}
    <p className="report-meta">{copy.chart.note}</p>
  </>;
}

export function ReportReading({report}:ReadingProps) {
  const book = fullRelationshipBook(report);
  if (book) return <><style>{bookStyles}</style><div dangerouslySetInnerHTML={{__html:relationshipBookMarkup(report,book)}}/></>;
  const profile = report.input.profile;
  const copy = reportPageCopy(profile.language);
  const complete = report.access === 'full' && report.full_state === 'ready';
  const natal = report.format === 'roxy-natal';
  const marriage = report.format === 'thai-marriage';
  const personal = report.format === 'western-personal';
  const relationship = personal && !!report.input.relationship;
  const sectioned = natal || marriage || relationship;
  const answers = complete ? report.personal?.relationship_sections : report.personal?.relationship_preview_sections;
  const sections = relationship
    ? report.catalog.map(item => ({...item,paragraphs:answers?.[item.key as 'judgment'|'basis'] || []}))
    : sectioned ? readingSections(report) : [];
  const title = sectioned || complete ? report.title : personal ? copy.personal.freeTitle : copy.report.freeTitle;
  const opening = natalPreviewOpening(report);
  const metadata = opening ? '' : natal && !complete
    ? [profile.birth_date,profile.birth_time,profile.birthplace].filter(Boolean).join(' · ')
    : complete && !personal ? profile.birthplace : !sectioned && !personal && !complete ? copy.report.freeHint : '';
  return <article className={'report-reading report-card' + (complete ? ' report-complete' : '')} aria-label={title}>
    <h1>{title}</h1>
    {opening?.paragraphs.map((paragraph,i) => <p key={i}>{paragraph}</p>)}
    {metadata && <p className="report-meta">{metadata}</p>}
    {sectioned ? sections.map(section => {
      if (!section.paragraphs.length || section.key === opening?.key || marriage && !complete && section.key === 'birth_details') return null;
      const titles = marriageCopy.zh.preview;
      const index = report.marriage?.preview?.findIndex(item => item.key === section.key) ?? -1;
      const useOldTitle = marriage && !complete && profile.language === 'zh' && titles.length === report.marriage?.preview?.length &&
        index > 0 && (section.key !== 'relationship_style' || !!profile.birth_time);
      return <section className="report-section" key={section.key}>
        <h2>{useOldTitle ? titles[index] : section.title}</h2>
        {section.paragraphs.map((paragraph, i) => <p key={i}>{paragraph}</p>)}
      </section>;
    }) : complete ? <CompleteReading report={report}/> : <FreeReading report={report}/>}
  </article>;
}
