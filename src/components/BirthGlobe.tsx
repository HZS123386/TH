import { memo, useId } from 'react';
import type { CSSProperties } from 'react';
import { ASTRO_COPY } from '../astrology';
import type { City } from '../regions';
import type { Language } from '../language';
import landMap from '../assets/birth-globe-land.svg';
import americasMap from '../assets/birth-globe-americas.svg';

const RADIUS = 166;
const CENTER = { x: 240, y: 225 };
const radians = (degrees: number) => degrees * Math.PI / 180;

// Matches the local Natural Earth land asset's orthographic projection.
function project(latitude: number, longitude: number, western: boolean) {
  const phi = radians(latitude);
  const lambda = radians(longitude - (western ? -102 : 110));
  const tilt = radians(western ? 26 : 18);
  return {
    x: CENTER.x + RADIUS * Math.cos(phi) * Math.sin(lambda),
    y: CENTER.y - RADIUS * (Math.cos(tilt) * Math.sin(phi) - Math.sin(tilt) * Math.cos(phi) * Math.cos(lambda)),
    depth: Math.sin(tilt) * Math.sin(phi) + Math.cos(tilt) * Math.cos(phi) * Math.cos(lambda),
  };
}

function gridLine(points: Array<[number, number]>, western: boolean) {
  let visible = false;
  return points.map(([latitude, longitude]) => {
    const point = project(latitude, longitude, western);
    if (point.depth <= 0) { visible = false; return ''; }
    const command = visible ? 'L' : 'M';
    visible = true;
    return `${command}${point.x.toFixed(1)},${point.y.toFixed(1)}`;
  }).join('');
}

const GRATICULES = [false, true].map((western) => [
  ...Array.from({ length: 12 }, (_, index) => gridLine(Array.from({ length: 61 }, (_, step) => [step * 3 - 90, index * 30 - 180]), western)),
  ...[-60, -30, 0, 30, 60].map((latitude) => gridLine(Array.from({ length: 121 }, (_, step) => [latitude, step * 3 - 180]), western)),
].join(''));
const STARS = Array.from({ length: 17 }, (_, index) => ({ x: 22 + (index * 113) % 432, y: 30 + (index * 73) % 360 }));

export const BirthGlobe = memo(function BirthGlobe({ city, language }: { city: City | undefined; language: Language }) {
  const id = useId().replace(/:/g, '');
  const latitude = city?.latitude ?? 13.7563;
  const longitude = city?.longitude ?? 100.5018;
  const western = city?.country === 'US' && project(latitude, longitude, true).depth > project(latitude, longitude, false).depth;
  const point = project(latitude, longitude, western);
  return (
    <figure className="astro-city-figure" data-city={city?.id ?? 'unselected'}>
      <svg className="birth-globe-visual" viewBox="0 0 480 480" aria-hidden="true" focusable="false">
        <defs>
          <radialGradient id={`${id}-ocean`} cx="32%" cy="23%" r="80%">
            <stop stopColor="#427cad" /><stop offset=".32" stopColor="#173e61" /><stop offset=".75" stopColor="#111e3d" /><stop offset="1" stopColor="#080c20" />
          </radialGradient>
          <radialGradient id={`${id}-aura`}>
            <stop offset=".53" stopColor="#5e9cd0" stopOpacity="0" /><stop offset=".72" stopColor="#6d91e8" stopOpacity=".35" /><stop offset="1" stopColor="#6750b7" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`${id}-shade`} cx="28%" cy="24%" r="80%">
            <stop offset=".2" stopColor="#c7f5ff" stopOpacity=".08" /><stop offset=".7" stopColor="#090d28" stopOpacity=".05" /><stop offset="1" stopColor="#06081c" stopOpacity=".8" />
          </radialGradient>
          <linearGradient id={`${id}-rim`} x2="1" y2="1">
            <stop stopColor="#c9faff" /><stop offset=".38" stopColor="#70b7d7" /><stop offset=".7" stopColor="#384a83" /><stop offset="1" stopColor="#b18ff2" />
          </linearGradient>
          <radialGradient id={`${id}-moon`} cx="29%" cy="25%" r="75%">
            <stop stopColor="#f4e7ff" /><stop offset=".3" stopColor="#a6a3d5" /><stop offset="1" stopColor="#27294e" />
          </radialGradient>
          <linearGradient id={`${id}-orbit`}><stop stopColor="#b7aeff" stopOpacity=".05" /><stop offset=".5" stopColor="#94e8f2" stopOpacity=".75" /><stop offset="1" stopColor="#cfb9fb" stopOpacity=".1" /></linearGradient>
          <linearGradient id={`${id}-scan`} x2="0" y2="1"><stop stopColor="#b5f3ff" stopOpacity="0" /><stop offset=".8" stopColor="#b5f3ff" stopOpacity=".08" /><stop offset="1" stopColor="#b5f3ff" stopOpacity="0" /></linearGradient>
          <filter id={`${id}-glow`} x="-100%" y="-100%" width="300%" height="300%"><feGaussianBlur stdDeviation="4" /></filter>
          <clipPath id={`${id}-sphere`}><circle cx="240" cy="225" r={RADIUS} /></clipPath>
        </defs>

        <circle cx="240" cy="225" r="226" fill={`url(#${id}-aura)`} />
        <g fill="#cbe9ff" className="birth-globe-stars">
          {STARS.map(({ x, y }, index) => <circle key={index} cx={x} cy={y} r={index % 5 === 0 ? 1.6 : .8} opacity={index % 3 === 0 ? .7 : .28} />)}
        </g>
        <g transform="rotate(-23 240 225)" fill="none">
          <ellipse cx="240" cy="225" rx="221" ry="72" stroke="#9496db" strokeOpacity=".35" strokeWidth=".8" />
          <ellipse cx="240" cy="225" rx="231" ry="79" stroke="#9496db" strokeOpacity=".15" strokeDasharray="1 9" />
        </g>
        <circle cx="240" cy="225" r="181" fill="none" stroke="#8adbe9" strokeWidth=".7" strokeDasharray="25 175 50 310" opacity=".3" />
        <circle cx="240" cy="225" r={RADIUS} fill={`url(#${id}-ocean)`} />
        <g clipPath={`url(#${id}-sphere)`}>
          <path d={GRATICULES[western ? 1 : 0]} fill="none" stroke="#9bcde8" strokeWidth=".65" opacity=".14" />
          <image href={western ? americasMap : landMap} width="480" height="480" />
          <circle cx="240" cy="225" r={RADIUS} fill={`url(#${id}-shade)`} />
          <rect className="birth-globe-scan" x="60" y="40" width="360" height="105" fill={`url(#${id}-scan)`} />
          <circle cx="240" cy="225" r="164.5" fill="none" stroke={`url(#${id}-rim)`} strokeWidth="3" opacity=".34" />
        </g>
        <circle cx="240" cy="225" r={RADIUS} fill="none" stroke={`url(#${id}-rim)`} strokeWidth="1.25" />
        <path d="M97 141A166 166 0 0 1 264 61" fill="none" stroke="#b4f1ff" strokeWidth="2" opacity=".65" filter={`url(#${id}-glow)`} />
        <g transform="rotate(-23 240 225)">
          <path d="M19 225A221 72 0 0 0 461 225" fill="none" stroke={`url(#${id}-orbit)`} strokeWidth="1.1" />
          <g className="birth-globe-satellite">
            <circle r="9" fill="#a3dbfa" opacity=".45" filter={`url(#${id}-glow)`} />
            <circle r="3.2" fill="#d6f6ff" /><path d="M-8 0H-5M5 0H8M0-8V-5M0 5V8" stroke="#b5e6ff" strokeWidth=".8" />
          </g>
        </g>
        <g className="birth-globe-moon">
          <circle cx="397" cy="104" r="14" fill="#9c8ce2" opacity=".3" filter={`url(#${id}-glow)`} />
          <circle cx="397" cy="104" r="10" fill={`url(#${id}-moon)`} />
          <circle cx="394" cy="102" r="2.6" fill="#69658f" opacity=".35" /><circle cx="400" cy="108" r="1.7" fill="#69658f" opacity=".3" />
        </g>
        <g className="birth-globe-marker" data-active={Boolean(city)} style={{ '--marker-x': point.x + 'px', '--marker-y': point.y + 'px' } as CSSProperties}>
          <g key={city?.id ?? 'preview'}>
            <circle className="birth-globe-pulse" r="9" fill="none" stroke="#b9f6fa" strokeWidth="1" />
            <circle className="birth-globe-pulse birth-globe-pulse--echo" r="9" fill="none" stroke="#b9f6fa" strokeWidth="1" />
            <circle r="10" fill="#a3eaff" opacity=".3" filter={`url(#${id}-glow)`} />
            <circle r="5.2" fill="#132e4e" stroke="#d5f9ff" strokeWidth="1.3" />
            <circle r="2.1" fill="#e1fdff" />
            <path d="M0-9V-28L8-36" fill="none" stroke="#bdf3ff" strokeOpacity=".8" />
            <path d="m8-40 4 4-4 4-4-4Z" fill="#defdff" />
          </g>
        </g>
      </svg>
      <figcaption className="birth-globe-caption" aria-live="polite">
        <span className="birth-globe-caption-dot" aria-hidden="true" />
        <span className="min-w-0">
          <strong>{city?.name[language] ?? ASTRO_COPY[language].localSky}</strong>
          {city ? <span className="astro-coordinates" lang="en">{Math.abs(city.latitude).toFixed(2)}° {city.latitude >= 0 ? 'N' : 'S'} <i>·</i> {Math.abs(city.longitude).toFixed(2)}° {city.longitude >= 0 ? 'E' : 'W'}</span>
            : <span className="birth-globe-caption-hint">{ASTRO_COPY[language].cityLabel}</span>}
        </span>
      </figcaption>
    </figure>
  );
});
