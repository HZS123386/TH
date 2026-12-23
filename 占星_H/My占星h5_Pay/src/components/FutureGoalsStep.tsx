import { Baby, BriefcaseBusiness, Check, Earth, Gem, GraduationCap, HeartPulse, HouseHeart, Plus, UsersRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useId } from 'react';
import type { CSSProperties } from 'react';
import { FUTURE_GOALS_COPY, FUTURE_GOAL_IDS, MAX_FUTURE_GOALS } from '../futureGoals';
import type { FutureGoalId } from '../futureGoals';
import { COPY } from '../language';
import type { Language } from '../language';
import './FutureGoalsStep.css';

const GOAL_STARS = {
  family:    { icon: HouseHeart,         tint: '#eeb9d2', x: 44,  y: 95 },
  career:    { icon: BriefcaseBusiness, tint: '#f2cd96', x: 91,  y: 60 },
  health:    { icon: HeartPulse,        tint: '#a8ded1', x: 133, y: 82 },
  marriage:  { icon: Gem,               tint: '#d2b8f3', x: 173, y: 39 },
  travel:    { icon: Earth,             tint: '#a9dcf2', x: 219, y: 63 },
  education: { icon: GraduationCap,     tint: '#bec8fc', x: 259, y: 24 },
  friends:   { icon: UsersRound,        tint: '#edbfa7', x: 305, y: 48 },
  children:  { icon: Baby,              tint: '#e3dda2', x: 353, y: 23 },
} satisfies Record<FutureGoalId, { icon: LucideIcon; tint: string; x: number; y: number }>;

const ORIGIN = { x: 48, y: 143 };
const HORIZON = 'M-14 175 Q15 156 48 143 C156 97 295 85 414 147';
const FLIGHT = 'M12 115 C79 40 141 28 206 47 S318 61 386 9';
const STAR = 'M0 -6 Q.9 -1.2 6 0 Q1.1 .8 0 6 Q-.9 1.1 -6 0 Q-1.1 -.9 0 -6Z';
const GUIDE = `M${ORIGIN.x} ${ORIGIN.y} ` + FUTURE_GOAL_IDS.map((id) => `L${GOAL_STARS[id].x} ${GOAL_STARS[id].y}`).join(' ');
const DISTANT_STARS = [[24, 64], [62, 24], [76, 84], [114, 33], [152, 105], [195, 13], [238, 89], [288, 15], [332, 77], [374, 54]];

type Props = {
  language: Language;
  value: FutureGoalId[];
  onToggle: (goal: FutureGoalId) => void;
  onBack: () => void;
  onNext: () => void;
};

function GoalConstellation({ value, language }: Pick<Props, 'value' | 'language'>) {
  const id = useId();
  // Connect in sky order so removing a middle goal joins its neighbours without crossing paths.
  const route = FUTURE_GOAL_IDS.filter((goal) => value.includes(goal));
  const latest = value[value.length - 1];
  return (
    <svg className="future-constellation" viewBox="0 0 400 176" aria-hidden="true" focusable="false">
      <defs>
        <radialGradient id={id + '-sky'}>
          <stop stopColor="#817db1" stopOpacity=".3" />
          <stop offset=".57" stopColor="#716098" stopOpacity=".17" />
          <stop offset="1" stopColor="#65518b" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={id + '-rim'}>
          <stop stopColor="#87b8e1" stopOpacity="0" /><stop offset=".15" stopColor="#a8cfec" />
          <stop offset=".42" stopColor="#ffdfb4" /><stop offset=".63" stopColor="#dfb5eb" />
          <stop offset=".87" stopColor="#939ace" stopOpacity=".68" /><stop offset="1" stopColor="#9f8bc4" stopOpacity="0" />
        </linearGradient>
        <linearGradient id={id + '-planet'} x1="0" y1="0" x2="0" y2="1">
          <stop stopColor="#605278" stopOpacity=".56" /><stop offset=".19" stopColor="#3f385c" stopOpacity=".72" />
          <stop offset=".65" stopColor="#211a36" stopOpacity=".48" /><stop offset="1" stopColor="#211a36" stopOpacity="0" />
        </linearGradient>
      </defs>

      <ellipse cx="192" cy="91" rx="194" ry="80" fill={`url(#${id}-sky)`} />
      <g fill="#e5d7ee" opacity=".62">
        {DISTANT_STARS.map(([x, y], index) => <circle key={x} cx={x} cy={y} r={index % 3 === 0 ? 1.1 : .7} />)}
      </g>
      <path d={HORIZON + ' V178 H-14Z'} fill={`url(#${id}-planet)`} />
      <g fill="none" stroke={`url(#${id}-rim)`}>
        <path className="future-atmosphere" d={HORIZON} />
        <path d={HORIZON} strokeWidth="1.25" />
        <path d="M7 175 Q178 73 393 144" opacity=".2" strokeWidth=".7" />
      </g>
      <path d={GUIDE} fill="none" stroke="#d7c9ef" strokeOpacity=".28" strokeWidth="1" strokeDasharray="1 6" strokeLinecap="round" />
      <g fill="none" strokeLinecap="round">
        <path className="future-comet-tail" d={FLIGHT} pathLength="1" />
        <path className="future-comet-head" d={FLIGHT} pathLength="1" />
      </g>

      {route.map((goal, index) => {
        const previous = route[index - 1];
        const from = index === 0 ? ORIGIN : GOAL_STARS[previous];
        const to = GOAL_STARS[goal];
        return <path key={`${previous ?? 'origin'}-${goal}`} className="future-route-link" pathLength="1"
          stroke={to.tint} d={`M${from.x} ${from.y} L${to.x} ${to.y}`} />;
      })}
      <g transform={`translate(${ORIGIN.x} ${ORIGIN.y})`} fill="none">
        <ellipse rx="13" ry="3.2" transform="rotate(-22)" stroke="#ffe3bc" strokeWidth=".7" opacity=".6" />
        <path className="future-origin-star" d={STAR} fill="#fff1cd" />
      </g>
      {FUTURE_GOAL_IDS.map((goal) => {
        const { x, y, tint } = GOAL_STARS[goal];
        const lit = value.includes(goal);
        return <g key={goal} className="future-star" data-goal={goal} data-lit={lit} transform={`translate(${x} ${y})`}
          style={{ color: tint }}>
          <circle className="future-star-halo" r="9" fill="currentColor" />
          <path className="future-star-core" d={STAR} fill="currentColor" />
          {lit && <circle className="future-star-ripple" r="9" fill="none" stroke="currentColor" strokeWidth=".85" />}
        </g>;
      })}
      {latest && <text key={latest} className="future-star-name" x={GOAL_STARS[latest].x} y={GOAL_STARS[latest].y + 20}
        textAnchor={GOAL_STARS[latest].x < 70 ? 'start' : GOAL_STARS[latest].x > 310 ? 'end' : 'middle'}>
        {FUTURE_GOALS_COPY[language].options[latest].label}
      </text>}
    </svg>
  );
}

export function FutureGoalsStep({ language, value, onToggle, onBack, onNext }: Props) {
  const copy = FUTURE_GOALS_COPY[language];
  const common = COPY[language];
  return (
    <section className="future-goals-step route-enter mx-auto max-w-md text-center" aria-labelledby="page-title">
      <h1 className="step-title" id="page-title" tabIndex={-1}>
        {copy.title.lead}<span className="text-acid">{copy.title.accent}</span><span className="inline-block">{copy.title.end}</span>
      </h1>
      <p id="future-goals-hint" className="future-goals-hint text-mist">
        {copy.hint}<span aria-hidden="true"> · </span><span aria-live="polite" aria-atomic="true">{copy.selected(value.length)}</span>
      </p>
      <fieldset className="min-w-0" aria-labelledby="page-title" aria-describedby="future-goals-hint">
        <div className="future-goal-options mx-auto flex flex-wrap justify-center">
          {FUTURE_GOAL_IDS.map((goal) => {
            const { icon: Icon, tint } = GOAL_STARS[goal];
            const checked = value.includes(goal);
            const Indicator = checked ? Check : Plus;
            return (
              <label key={goal} className="future-goal-chip relative inline-flex cursor-pointer items-center justify-center rounded-full"
                data-selected={checked} data-disabled={!checked && value.length >= MAX_FUTURE_GOALS} style={{ '--goal-tint': tint } as CSSProperties}>
                <input data-btn={`goal_${goal}`} type="checkbox" name="futureGoal" className="sr-only" value={goal} checked={checked}
                  disabled={!checked && value.length >= MAX_FUTURE_GOALS} onChange={() => onToggle(goal)} />
                <Icon size={20} strokeWidth={1.65} className="future-goal-icon shrink-0" aria-hidden="true" />
                <span>{copy.options[goal].label}</span>
                <Indicator size={13} strokeWidth={1.75} className="future-goal-indicator shrink-0" aria-hidden="true" />
              </label>
            );
          })}
        </div>
      </fieldset>
      <GoalConstellation language={language} value={value} />
      <p id="report-use-notice" className="mx-auto mb-2 max-w-sm px-2 text-sm leading-relaxed text-mist text-balance">{copy.notice}</p>
      <div className="future-goals-actions journey-actions justify-center">
        <button data-btn="back" type="button" className="button button--quiet" onClick={onBack}>{common.back}</button>
        <button data-btn="submit_goals" type="button" className="button button--primary" aria-describedby="report-use-notice"
          disabled={value.length === 0 || value.length > MAX_FUTURE_GOALS} onClick={onNext}>{copy.submit}</button>
      </div>
    </section>
  );
}
