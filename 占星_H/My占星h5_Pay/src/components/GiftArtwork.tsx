import { artwork } from '../artwork';

const stars = [
  [22, 42, 2.5], [69, 75, 4.6], [42, 118, 2.6], [107, 112, 1.9], [111, 37, 3],
  [276, 30, 2.5], [317, 73, 2.5], [337, 113, 4], [371, 85, 1.8], [300, 130, 1.6],
];

function Star({ x, y, r }: { x: number; y: number; r: number }) {
  return <path transform={'translate('+x+' '+y+') scale('+r+')'}
    d="M0-1.45Q.14-.18 1 0Q.14.18 0 1.45Q-.14.18-1 0Q-.14-.18 0-1.45" fill="currentColor"/>;
}

export function GiftSky() {
  return <div className="gift-sky relative isolate pointer-events-none" aria-hidden="true">
    <svg className="absolute inset-0 size-full" viewBox="0 0 400 154" fill="none">
      <g stroke="#c4adee" strokeWidth=".75" opacity=".44">
        <path d="M-10 60 22 42 69 75 107 112 42 118 69 75 111 37"/>
        <path d="M276 30 317 73 337 113 371 85 403 92M317 73 371 85M337 113 300 130"/>
      </g>
      {Array.from({length: 68}, (_,i)=>
        <circle key={i} cx={6+i*47%388} cy={5+i*i*7%143} r={i%6===0?1.15:.7}
          fill={i%3===0?'#ffd296':'#e6d9fe'} opacity={.24+i%6*.1}/>)}
      {stars.map(([x,y,r],i)=><g key={x} color={i%2 ? '#ffdda7' : '#c7d9ff'}>
        <circle cx={x} cy={y} r={r*1.25} fill="currentColor" opacity=".13"/>
        <Star x={x} y={y} r={r}/>
      </g>)}
      <ellipse cx="200" cy="82" rx="141" ry="31" transform="rotate(-13 200 82)" stroke="#f0c998" strokeWidth=".8" opacity=".38"/>
      <circle cx="85" cy="127" r="2.4" fill="#e3fb9d"/>
      <circle cx="331" cy="43" r="2" fill="#f0c998"/>
    </svg>
    <img className="celestial-image absolute" src={artwork.moon.src} alt="" width="1056" height="1056"/>
  </div>;
}

export function ReadingEmblem({tarot}: {tarot: boolean}) {
  return <svg viewBox="0 0 42 42" fill="none" stroke="currentColor" strokeLinecap="round"
    strokeLinejoin="round" strokeWidth="1.35" aria-hidden="true" className="gift-emblem shrink-0">
    {tarot ? <>
      <path d="M10 33 6 10q-.3-2 1.5-2.5l14-3q2-.4 2.4 1.6l.6 2.5M11 26l-2.6-15.6L16 9"/>
      <g transform="rotate(10 23 23)">
        <rect x="13" y="8" width="19.5" height="28" rx="2.5"/>
        <rect x="15.5" y="10.5" width="14.5" height="23" rx="1.3" strokeWidth=".85"/>
        <path d="M23.5 16.5a6 6 0 1 0 4.7 9.2 6 6 0 0 1-4.7-9.2Z" fill="currentColor" stroke="none"/>
        <g stroke="none"><Star x={26} y={19} r={2.3}/><Star x={21} y={30} r={1}/></g>
      </g>
      <g stroke="none"><Star x={7} y={33} r={2.9}/><Star x={35} y={7} r={2}/></g>
    </> : <g transform="translate(21 21)">
      <circle r="18"/><circle r="14.5" strokeWidth=".85"/>
      {Array.from({length:12},(_,i)=><path key={i} transform={'rotate('+i*30+')'} d="M0 -14.5V-18" strokeWidth=".9"/>)}
      {[0,90,180,270].map(angle=><g key={angle} transform={'rotate('+angle+')'}>
        <path d="M-3-3 0-14 3-3 0 0Z" strokeWidth=".85"/>
        <path fill="currentColor" stroke="none" d="M0-14 3-3 0 0ZM3-5 8-8 5-3Z"/>
      </g>)}
      <circle r="3.2" fill="#fff3d9"/><circle r="1.25" fill="currentColor" stroke="none"/>
    </g>}
  </svg>;
}
