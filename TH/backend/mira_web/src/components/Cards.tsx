import { useLayoutEffect, useRef } from 'react'
import type { PickedCard, Copy } from '../content'

interface Props {
  cards: PickedCard[]
  positions: string[]
  t: Copy
  origins?: DOMRect[]
}

export function Cards({ cards, positions, t, origins }: Props) {
  const grid = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    if (!origins) return
    const faces = grid.current!.querySelectorAll('.mn-card-art')
    const animations = origins.map((origin, index) => {
      const face = faces[index]
      const bounds = face.getBoundingClientRect()
      const dx = origin.left + origin.width / 2 - bounds.left - bounds.width / 2
      const dy = origin.top + origin.height / 2 - bounds.top - bounds.height / 2
      const scale = Math.min(origin.width / bounds.width, origin.height / bounds.height)
      return face.animate(
        [
          {
            transform: `translate(${dx}px,${dy}px) scale(${scale}) perspective(340px) rotateY(-72deg)`,
            opacity: 0.65,
          },
          { transform: 'translate(0,0) scale(1) perspective(340px) rotateY(0deg)', opacity: 1 },
        ],
        { duration: 242, delay: index * 29, easing: 'cubic-bezier(.2,.7,.25,1)', fill: 'backwards' },
      )
    })
    return () => animations.forEach((a) => a.cancel())
  }, [origins])
  return (
    <div ref={grid} className={origins ? 'mn-cards mn-question-cards' : 'mn-cards'}>
      {cards.map(({ id, reversed }, i) => (
        <figure key={id} data-card-slot={i} data-card-id={id} data-reversed={reversed}>
          <div className="mn-card-art" data-card-art={i} data-card-id={id} data-reversed={reversed} aria-hidden="true">
            <span>✦</span>
          </div>
          <figcaption>
            <span data-spread-position={i} hidden={!positions[i]}>
              {positions[i]}
            </span>
            <strong data-card-title={i} aria-label={t[id] + ' · ' + t.orientation[Number(reversed)]}>
              {t[id]}{reversed && ' ↓'}
            </strong>
          </figcaption>
        </figure>
      ))}
    </div>
  )
}
