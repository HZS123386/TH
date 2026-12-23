import { useId } from 'react';

// Engraved celestial dial. No external assets or tracking on this page.
export function Orbital({small=false}:{small?:boolean}) {
  const id=useId().replaceAll(':','');
  const signs=Array.from('♈♉♊♋♌♍♎♏♐♑♒♓');
  return <svg className={small?'small-dial':'dial'} viewBox="-200 -200 400 400" fill="none" aria-hidden="true">
    <defs>
      <linearGradient id={id+'glow'} x1="0" y1="0" x2="1" y2="1">
        <stop stopColor="#fff5d7"/><stop offset=".68" stopColor="#f6c89d"/><stop offset="1" stopColor="#c38e6e"/>
      </linearGradient>
      <radialGradient id={id+'sky'}>
        <stop stopColor="#694d91"/><stop offset=".7" stopColor="#3d2a61"/><stop offset="1" stopColor="#281d45"/>
      </radialGradient>
    </defs>
    <circle r="169" fill={'url(#'+id+'sky)'} stroke="currentColor" strokeWidth=".65"/>
    <g stroke="currentColor" strokeWidth=".65" opacity=".72">
      {[51,103,119,122,152,166,178].map(r=><circle key={r} r={r}/>)}
      {Array.from({length:120},(_,i)=><path key={i} d={'M0 -165v'+(i%5?4:10)} transform={'rotate('+3*i+')'}/>)}
      {signs.map((s,i)=><path key={s} d="M0 -152V-119 M0 -103L89.2 51.5" opacity=".7" transform={'rotate('+30*i+')'}/>)}
      <ellipse rx="196" ry="63" transform="rotate(-27)" strokeWidth=".9"/>
    </g>
    {signs.map((s,i)=><text key={s} fill="currentColor" fontSize="16" textAnchor="middle" y="-131" transform={'rotate('+(30*i+15)+')'}>{s+'︎'}</text>)}
    <g stroke="currentColor" strokeWidth=".85">{Array.from({length:48},(_,i)=>
      <path key={i} d={'M0 -53v-'+(i%6===0?38:i%2===0?22:11)} transform={'rotate('+i*7.5+')'}/>)}</g>
    <circle r="48" fill={'url(#'+id+'glow)'}/>
    <circle r="41.5" cx="14" cy="-9" fill="#3a285a"/>
    <path fill="#fff2cf" d="M12 -32Q12 2 34 3Q13 5 12 32Q10 5 -10 3Q10 1 12 -32Z"/>
    <g fill="#fbdbad">{[[158,-98,5],[-129,106,4],[-41,-168,3],[78,68,3],[46,-90,3],[-84,-47,4]].map(([x,y,r])=><circle key={x} cx={x} cy={y} r={r}/>)}</g>
  </svg>;
}
