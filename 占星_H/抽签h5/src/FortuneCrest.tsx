import { useId } from 'react';

function CloudWing() {
  return (
    <>
      <g fill="none" stroke="currentColor" strokeWidth=".8" strokeLinecap="round">
        <path opacity=".45" d="M-9 85Q64 34 172 23M-4 42Q79 87 173 97" />
        <path opacity=".65" d="M-8 93Q65 37 159 29" strokeDasharray="1 5" />
        <path d="M40 67h49c6 0 9-3 9-7 0-5-4-8-9-7C87 41 70 40 66 51c-8-3-15 2-15 8H36m22 2h16c-4-1-5-5-3-8 3-5 10-5 12 0 1 3-1 6-4 6m9 2h24m-55 12h22m-31-6H26" />
        <path d="M99 82h24c4 0 6-2 6-5 0-4-3-6-7-5-2-6-11-6-12 1h-8m14 4h-12" opacity=".85"/>
      </g>
      <path fill="currentColor" d="m117 35 2 5 5 2-5 2-2 6-2-6-5-2 5-2zM87 19l1.1 3.5L92 24l-3.9 1.4L87 29l-1.1-3.6L82 24l3.9-1.5zm48 64 1.2 3.7L140 88l-3.8 1.2L135 93l-1.3-3.8L130 88l3.7-1.3z"/>
      <g fill="currentColor">
        <circle cx="49" cy="14" r="1.2"/><circle cx="64" cy="27" r=".75"/>
        <circle cx="55" cy="89" r="1.2"/><circle cx="97" cy="95" r=".8"/>
        <circle cx="137" cy="58" r="1.15"/><circle cx="134" cy="18" r=".9"/>
      </g>
    </>
  );
}

export function FortuneCrest({ paid }: { paid: boolean }) {
  const id = useId().replace(/:/g, '');
  return (
    <svg viewBox="0 0 400 116" className="gift-crest" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={id + 'stone'} cx="40%" cy="22%" r="85%">
          <stop stopColor={paid ? '#26765d' : '#bf4e32'} />
          <stop offset="1" stopColor={paid ? '#103b32' : '#712017'} />
        </radialGradient>
      </defs>
      <CloudWing />
      <g transform="translate(400 0) scale(-1 1)"><CloudWing /></g>
      <g transform="translate(200 59)">
        <g className="gift-sun" stroke="currentColor" strokeWidth=".85">
          {Array.from({length:64},(_,i) =>
            <path key={i} transform={'rotate(' + i*5.625 + ')'}
              d={i%4 === 0 ? 'M0 -41V-50' : i%2 === 0 ? 'M0 -41V-46' : 'M0 -41V-43'} />)}
        </g>
        <g stroke="currentColor" fill="none">
          <circle r="39.5" strokeWidth="1.1" />
          <circle r="36.5" fill={'url(#' + id + 'stone)'} strokeWidth="1.4" />
          <circle r="32.7" strokeDasharray="1.2 3.5" strokeWidth=".8" opacity=".85" />
        </g>
        <path fill="currentColor" d="M0-56 2.4-50 0-44-2.4-50ZM0 44 2.4 50 0 56-2.4 50ZM44 0 50-2.4 56 0 50 2.4ZM-44 0-50-2.4-56 0-50 2.4Z"/>
        {paid ?
          <path className="gift-check" d="M-15 0-4 11 16-12" fill="none" stroke="#c2ffe1" strokeWidth="4.4" strokeLinejoin="round" strokeLinecap="round"/> :
          <g fill="none" stroke="#ffe1a2" strokeWidth="2" strokeLinejoin="round">
            <path d="M-15 0v14q0 2 2 2h26q2 0 2-2V0M0-9v25M0-9c-13 0-16-10-9-10 4 0 7 5 9 10Zm0 0c13 0 16-10 9-10-4 0-7 5-9 10Z"/>
            <rect x="-18" y="-9" width="36" height="9" rx="2"/>
          </g>}
      </g>
    </svg>
  );
}
