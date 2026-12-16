import { Brain, Compass, Eclipse, Heart, Moon, Mountain, Orbit, Sun, Sunrise, Zap } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import { observeMedia } from '../browser';
import type { CSSProperties } from 'react';
import type { BirthChartSnapshot } from '../birthChart';
import { planetArtwork } from '../artwork';
import { BIRTH_CHART_COPY } from '../birthChartCopy';
import { COPY } from '../language';
import type { Language } from '../language';
import { getZodiacByIndex, ZODIAC_GLYPHS } from '../reading';
import './BirthChartStep.css';

type ResultId = 'moon' | 'sun' | 'ascendant';
type Props = {
  language: Language;
  chart: BirthChartSnapshot;
  complete: boolean;
  onComplete: () => void;
  onBack: () => void;
  onNext: () => void;
};

const DURATION = 4800;
const DRAW_START = 200;
const DRAW_END = DURATION - 240;
const ORBIT_RADII = [125, 153, 94] as const;
const RESULT_IDS: ResultId[] = ['moon', 'sun', 'ascendant'];
const RESULT_ICONS = { moon: Moon, sun: Sun, ascendant: Sunrise };
const STAGE_ICONS = [Moon, Orbit, Compass, Mountain, Eclipse, Zap, Heart, Brain];
const PLANET_GLYPHS = { sun: '☉', moon: '☽', mercury: '☿', venus: '♀', mars: '♂', jupiter: '♃', saturn: '♄', uranus: '♅', neptune: '♆', pluto: '♇' };
const PLANET_VISUALS = {
  sun: { color: '#ffd18a', radius: 18 }, moon: { color: '#b9e8ff', radius: 18 },
  mercury: { color: '#c9b2ff', radius: 10 }, venus: { color: '#f4b4dc', radius: 13 },
  mars: { color: '#ffad85', radius: 14 }, jupiter: { color: '#f6d4a7', radius: 16 },
  saturn: { color: '#efd4ff', radius: 17 }, uranus: { color: '#85ede3', radius: 12 },
  neptune: { color: '#8faeff', radius: 13 }, pluto: { color: '#c9a8ee', radius: 9 },
};
const point = (degrees: number, radius: number) => {
  const angle = (degrees - 90) * Math.PI / 180;
  return { x: 220 + Math.cos(angle) * radius, y: 220 + Math.sin(angle) * radius };
};
const TICKS = Array.from({ length: 72 }, (_, index) => {
  const degrees = index * 5;
  return { from: point(degrees, index % 6 === 0 ? 190 : 196), to: point(degrees, 202) };
});

function revealTime(index: number, count: number, beats: number) {
  const beat = Math.floor(index * beats / count);
  return DRAW_START + beat * (DRAW_END - DRAW_START) / beats;
}

export function BirthChartStep({ language, chart, complete, onComplete, onBack, onNext }: Props) {
  const copy = BIRTH_CHART_COPY[language];
  const common = COPY[language];
  const gradientId = useId();
  const [visibleStages, setVisibleStages] = useState(0);
  const [selected, setSelected] = useState<ResultId>('sun');
  const stageCount = copy.stages.length;
  const chosen = chart[selected];
  const nodes = chart.planets.map((planet, index) => ({
    ...planet, ...PLANET_VISUALS[planet.id], ...point(planet.longitude, ORBIT_RADII[index % ORBIT_RADII.length]),
  }));
  const aspects = nodes.flatMap((from, index) => nodes.slice(index + 1).flatMap((to) => {
    const distance = Math.abs(from.longitude - to.longitude);
    const separation = Math.min(distance, 360 - distance);
    const target = [60, 90, 120, 180].find((angle) => Math.abs(separation - angle) <= 6);
    return target ? [{
      key: `${from.id}-${to.id}`, from, to, kind: target === 60 || target === 120 ? 'soft' : 'hard',
    }] : [];
  })).slice(0, 14);
  // Sparse charts can also trace a planet to its own longitude on the zodiac rim.
  const longitudeGuides = nodes.slice(0, Math.max(0, 4 - aspects.length)).map((from) => ({
    key: `${from.id}-longitude`, from, to: point(from.longitude, 196), kind: 'longitude',
  }));
  const links = [...aspects, ...longitudeGuides];
  const beats = Math.max(links.length, stageCount);

  useEffect(() => {
    if (complete) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (reducedMotion.matches) {
      onComplete();
      return;
    }
    const stageTimers = Array.from({ length: stageCount }, (_, index) =>
      window.setTimeout(() => setVisibleStages(index + 1), revealTime(index, stageCount, beats)));
    const finish = window.setTimeout(onComplete, DURATION);
    const onMotionChange = () => { if (reducedMotion.matches) onComplete(); };
    const stopObserving = observeMedia(reducedMotion, onMotionChange);
    return () => {
      stageTimers.forEach((timer) => window.clearTimeout(timer));
      window.clearTimeout(finish);
      stopObserving();
    };
  }, [complete, onComplete, stageCount, beats]);

  return (
    <section className="natal-step mx-auto max-w-xl" aria-labelledby="page-title" data-ready={complete}>
      <div className="natal-intro route-enter">
        <p className="natal-kicker"><Orbit size={14} aria-hidden="true" /><span lang="en">LUNAMU</span> · {copy.chartLabel}</p>
        <h1 id="page-title" tabIndex={-1} className="step-title">{complete ? copy.readyTitle : copy.title}</h1>
        <p className="natal-description">{complete ? copy.readyDescription : copy.description}</p>
      </div>

      <div className="natal-scene" data-ready={complete} role="img" aria-label={copy.chartLabel}>
        <div className="natal-nebula" />
        <span className="natal-depth-ring" />
        <svg className="natal-disc" viewBox="0 0 440 440" aria-hidden="true">
          <defs>
            <radialGradient id={`${gradientId}-glass`}>
              <stop offset="0" stopColor="#7446a1" stopOpacity=".36" />
              <stop offset=".65" stopColor="#100e29" stopOpacity=".78" />
              <stop offset="1" stopColor="#273650" stopOpacity=".3" />
            </radialGradient>
            <linearGradient id={`${gradientId}-edge`} x1="0" y1="0" x2="1" y2="1">
              <stop stopColor="#99f0ff" /><stop offset=".45" stopColor="#b18ef5" /><stop offset="1" stopColor="#ecffc3" />
            </linearGradient>
            {nodes.map((node) => <radialGradient key={node.id} id={`${gradientId}-${node.id}`} cx="28%" cy="25%" r="78%">
              <stop stopColor="#fff7ec" /><stop offset=".22" stopColor={node.color} />
              <stop offset=".65" stopColor={node.color} /><stop offset="1" stopColor="#16112f" />
            </radialGradient>)}
            {nodes.map((node) => <clipPath key={node.id} id={`${gradientId}-clip-${node.id}`}><circle r={node.radius} /></clipPath>)}
          </defs>
          <circle cx="220" cy="220" r="203" fill={`url(#${gradientId}-glass)`} stroke={`url(#${gradientId}-edge)`} strokeOpacity=".85" strokeWidth="1.2" />
          <g className="natal-orbit-segments" fill="none" stroke={`url(#${gradientId}-edge)`}>
            <circle cx="220" cy="220" r="209" pathLength="100" strokeDasharray="17 8 9 6" />
            <circle cx="220" cy="220" r="169" pathLength="100" strokeDasharray="28 5 12 5" />
          </g>
          <g className="natal-axis-spokes">{ZODIAC_GLYPHS.map((glyph, index) => {
            const from = point(index * 30, 165), to = point(index * 30, 202);
            return <line key={glyph} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />;
          })}</g>
          {ORBIT_RADII.map((radius) => <circle key={radius} className="natal-orbit-line" cx="220" cy="220" r={radius} />)}
          <g className="natal-ticks">{TICKS.map(({ from, to }, index) => <line key={index} x1={from.x} y1={from.y} x2={to.x} y2={to.y} />)}</g>
          <g className="natal-zodiac-wheel">{ZODIAC_GLYPHS.map((glyph, index) => {
            const position = point(index * 30 + 15, 181);
            return <text key={glyph} x={position.x} y={position.y} dominantBaseline="central" textAnchor="middle"
              data-highlight={chosen?.signIndex === index && complete}>{glyph}</text>;
          })}</g>
          <g className="natal-aspects">
            {links.map(({ key, from, to, kind }, index) => {
              const path = `M ${from.x} ${from.y} L ${to.x} ${to.y}`;
              const start = revealTime(index, links.length, beats);
              const duration = (revealTime(index + 1, links.length, beats) - start) * .93;
              return <g key={key} className="natal-connection" data-kind={kind}
                style={{ '--link-delay': `${start}ms`, '--link-duration': `${duration}ms` } as CSSProperties}>
                <path className="natal-aspect-link" d={path} pathLength="1" />
                {!complete && <path className="natal-link-tip" d={path} pathLength="1" />}
              </g>;
            })}
          </g>
          {nodes.map((node) => {
            const texture = node.id === 'moon' || node.id === 'mars' || node.id === 'saturn' ? planetArtwork[node.id] : null;
            const textureSize = node.radius * (node.id === 'saturn' ? 4.2 : 2.3);
            const surface = texture
              ? <image className="natal-planet-texture" href={texture} x={-textureSize / 2} y={-textureSize / 2}
                  width={textureSize} height={textureSize} />
              : <g transform={`scale(${node.radius})`}>
                  <path d="M-1,-.45 Q-.3,-.08 1,-.32 M-1,.12 Q.1,.48 1,.18" fill="none" stroke="#39244b" strokeOpacity=".26" strokeWidth=".16" />
                  <ellipse cx=".38" cy=".42" rx=".2" ry=".09" fill="#fff2da" opacity=".48" />
                </g>;
            return <g key={node.id} className="natal-planet" transform={`translate(${node.x} ${node.y})`}
              style={{ '--planet-color': node.color } as CSSProperties} data-focus={complete && selected === node.id} data-planet={node.id}>
              <circle className="natal-planet-aura" r={node.radius + 9} />
              <circle className="natal-planet-body" r={node.radius} fill={`url(#${gradientId}-${node.id})`} />
              {node.id === 'saturn' ? surface : <g clipPath={`url(#${gradientId}-clip-${node.id})`}>{surface}</g>}
              <circle className="natal-planet-rim" r={node.radius} />
              {!texture && <circle className="natal-planet-glint" cx={-node.radius * .35} cy={-node.radius * .35} r={node.radius * .16} />}
              {complete && <text className="natal-planet-symbol" x={node.radius + 6} y={node.radius + 7} textAnchor="middle" dominantBaseline="central">{PLANET_GLYPHS[node.id]}</text>}
            </g>;
          })}
          {complete && chart.ascendant && (() => {
            const position = point(chart.ascendant.longitude, 163);
            return <g className="natal-ascendant" data-focus={selected === 'ascendant'}>
              <path d={`M ${position.x - 5} ${position.y} L ${position.x} ${position.y - 7} L ${position.x + 5} ${position.y} L ${position.x} ${position.y + 7} Z`} />
            </g>;
          })()}
        </svg>
      </div>

      {!complete ? <ol className="natal-bubbles" aria-live="polite" aria-relevant="additions"
        style={{ '--bubble-count': stageCount } as CSSProperties}>
        {copy.stages.slice(0, visibleStages).map((label, index) => {
          const Icon = STAGE_ICONS[index] ?? Orbit;
          const row = visibleStages - index - 1;
          return <li key={index} className="natal-bubble-row" data-current={row === 0}
            style={{ '--bubble-row': row } as CSSProperties}>
            <span className="natal-bubble"><Icon size={14} aria-hidden="true" />{label}</span>
          </li>;
        })}
      </ol> : <div className="natal-results">
        <p className="sr-only" role="status">{copy.ready}</p>
        <div className="natal-result-tabs" role="group" aria-label={copy.ready}>
          {RESULT_IDS.map((id, index) => {
            const placement = chart[id];
            const sign = placement ? getZodiacByIndex(placement.signIndex, language) : null;
            const Icon = RESULT_ICONS[id];
            return <button data-btn={`chart_${id}`} key={id} type="button" className="natal-result" data-result={id} aria-pressed={selected === id}
              style={{ '--result-delay': `${index * 90}ms` } as CSSProperties} onClick={() => setSelected(id)}>
              <span className="natal-result-symbol" aria-hidden="true">{sign ? sign.glyph : <Orbit size={27} />}</span>
              <span className="natal-result-label"><Icon size={11} aria-hidden="true" />{copy.resultLabels[id]}</span>
              <strong>{sign?.label ?? copy.unknown}</strong>
            </button>;
          })}
        </div>
        {!chart.ascendant && <button data-btn="edit_birth" className="natal-edit" type="button" onClick={onBack}>{copy.editBirth}</button>}
      </div>}

      <div className="natal-actions journey-actions">
        <button data-btn="back" className="button button--quiet" type="button" onClick={onBack}>{common.back}</button>
        <button data-btn="next" className="button button--primary" type="button" disabled={!complete} onClick={onNext}>
          {complete ? common.next : copy.creating}
        </button>
      </div>
    </section>
  );
}
