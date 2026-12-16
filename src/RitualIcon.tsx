const marks = {
  vessel: (
    <>
      <path d="M5 11h14l-1.5 9H6.5L5 11Zm1 4h12" />
      <path d="m8.5 11-2-6m5 6V3.5m3 7.5 2.5-6" />
    </>
  ),
  slip: (
    <g transform="rotate(23 12 12)">
      <rect x="8.5" y="2.5" width="7" height="19" rx="1.6" />
      <path d="M11 7h2m-2 3h2m-2 3h2" />
    </g>
  ),
  brush: (
    <>
      <path d="m9 14 8.8-10a1.6 1.6 0 0 1 2.3 2.2L11 16m-2-2c-2-.1-3.4 1-3.6 2.6-.3 1.5-.8 2.5-2.4 3.3 3.8.6 7.4-.6 8-3.9L9 14Z" />
      <path d="M14.5 20H21" />
    </>
  ),
  seal: (
    <>
      <path d="M8 13h8l-1.5-3.2a2.8 2.8 0 1 0-5 0L8 13Z" />
      <rect x="4.5" y="13" width="15" height="7" rx="1.5" />
      <path d="M7.5 17h9" />
    </>
  ),
  knot: <path d="m12 3 7 7-7 7-7-7 7-7Zm0 4 3 3-3 3-3-3 3-3Zm0 10v4m-3-4-1 3m7-3 1 3" />,
  coin: (
    <>
      <circle cx="12" cy="12" r="8" />
      <rect x="9.5" y="9.5" width="5" height="5" rx="0.4" />
      <path d="M12 6.5v.7m0 9.6v.7" />
    </>
  ),
  scroll: (
    <>
      <path d="M7 5h11a2 2 0 0 1 2 2v1h-4M7 5a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-1H9v1a2 2 0 0 1-2 2" />
      <path d="M9 9h4m-4 3.5h7" />
    </>
  ),
  shake: (
    <>
      <rect x="8" y="3" width="8" height="18" rx="2" transform="rotate(13 12 12)" />
      <path d="M5 5.5a6 6 0 0 0-1.5 5.3m2-3.7a3.7 3.7 0 0 0-.5 2.4m14 9a6 6 0 0 0 1.5-5.3m-2 3.7a3.7 3.7 0 0 0 .5-2.4m-8.5 3.3h.1" />
    </>
  ),
};

export type RitualIconName = keyof typeof marks;

export function RitualIcon({ name, size = 20 }: { name: RitualIconName; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.55" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">
      {marks[name]}
    </svg>
  );
}
