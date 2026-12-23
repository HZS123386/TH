import {
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { cardIds, groups, spreads, words, type Language, type Spread, type PickedCard } from '../content'
import { newDraw, shuffled, type SavedDraw } from '../services/reading'
import { track } from '../services/activity'

interface Props {
  lang: Language
  spread: Spread
  onSpread: (spread: Spread) => void
  onReveal: (cards: PickedCard[], origins: DOMRect[], saved?: SavedDraw) => void
}

interface Drag {
  id: number
  x: number
  y: number
  center: number
  dx: number
  moved: boolean
  frame: number | null
}

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches
const createDeck = () => shuffled(cardIds).map((id) => ({ id, reversed: Math.random() < 0.5 }))
const wrap = (n: number, count: number) => ((n % count) + count) % count

function flyCard(button: HTMLButtonElement, frame: HTMLElement) {
  if (reduced() || !button.animate) return
  const face = button.querySelector<HTMLElement>('.mn-deck-face')!
  const bounds = face.getBoundingClientRect()
  const width = face.offsetWidth,
    height = face.offsetHeight
  const angle = button.style.getPropertyValue('--mn-wheel-angle')
  const fromX = bounds.left + bounds.width / 2,
    fromY = bounds.top + bounds.height / 2
  const target = frame.getBoundingClientRect()
  const dx = target.left + target.width / 2 - fromX,
    dy = target.top + target.height / 2 - fromY
  const scale = Math.min(target.width / width, target.height / height)
  const ghost = face.cloneNode(true) as HTMLElement
  ghost.classList.add('mn-pick-ghost')
  Object.assign(ghost.style, {
    left: `${fromX - width / 2}px`,
    top: `${fromY - height / 2}px`,
    width: `${width}px`,
    height: `${height}px`,
  })
  button.closest('#mira-night-demo')!.append(ghost)
  const animation = ghost.animate(
    [
      { transform: `rotate(${angle}) scale(1)`, opacity: 1 },
      {
        transform: `translate(${dx * 0.15}px, ${dy * 0.12 - 8}px) rotate(0deg) scale(.94)`,
        opacity: 0.95,
        offset: 0.29,
      },
      { transform: `translate(${dx}px, ${dy}px) rotate(0deg) scale(${scale})`, opacity: 0 },
    ],
    { duration: 240, easing: 'cubic-bezier(.25,.7,.26,1)', fill: 'both' },
  )
  return { ghost, animation }
}

export function Draw({ lang, spread, onSpread, onReveal }: Props) {
  const t = words[lang]
  const total = spreads[spread].count
  const layout = spreads[spread][lang]
  const [deck, setDeck] = useState(createDeck)
  const [picked, setPicked] = useState<number[]>([])
  const saved = useRef<SavedDraw>()
  const [width, setWidth] = useState(360)
  const [center, setCenter] = useState(0)
  const [dragging, setDragging] = useState(false)
  const wheel = useRef<HTMLDivElement>(null)
  const reveal = useRef<HTMLButtonElement>(null)
  const frames = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const suppressClick = useRef(false)
  const focusAfterPick = useRef(false)
  const flights = useRef(new Map<HTMLElement, Animation>())
  const slots = cardIds.map((_, i) => i).filter((i) => !picked.includes(i))
  const spacing = Math.max(52, Math.min(56, width / 7.5))
  const complete = picked.length === total

  function clearFlights() {
    flights.current.forEach((a, node) => {
      a.cancel()
      node.remove()
    })
    flights.current.clear()
  }

  useLayoutEffect(() => {
    function resize() {
      clearFlights()
      setWidth(wheel.current!.clientWidth || 360)
    }
    resize()
    window.addEventListener('resize', resize)
    return () => {
      window.removeEventListener('resize', resize)
      if (drag.current?.frame != null) cancelAnimationFrame(drag.current.frame)
      clearFlights()
    }
  }, [])

  useLayoutEffect(() => clearFlights(), [lang, spread])

  function focusSlot(slot: number) {
    wheel.current?.querySelector<HTMLButtonElement>(`[data-slot="${slot}"]`)?.focus({ preventScroll: true })
  }

  useLayoutEffect(() => {
    if (!picked.length) return
    if (complete) {
      reveal.current!.scrollIntoView({ block: 'nearest' })
      if (focusAfterPick.current) reveal.current!.focus({ preventScroll: true })
    } else if (focusAfterPick.current) focusSlot(slots[Math.round(center) % slots.length])
    focusAfterPick.current = false
  }, [picked])

  function select(slot: number, button: HTMLButtonElement, keyboard = false) {
    if (complete || picked.includes(slot)) return
    const flight = flyCard(button, frames.current!.children[picked.length] as HTMLElement)
    if (flight) {
      const { ghost, animation } = flight
      flights.current.set(ghost, animation)
      animation.onfinish = () => {
        flights.current.delete(ghost)
        ghost.remove()
      }
    }
    const current = Math.round(center) % slots.length
    setCenter(wrap(slots.indexOf(slot) < current ? current - 1 : current, slots.length - 1))
    focusAfterPick.current = keyboard
    const next = [...picked, slot]
    if (next.length === 1) track('first_pick')
    setPicked(next)
    if (next.length === total && location.protocol !== 'file:') {
      saved.current = newDraw({ spread, cards: next.map(i => deck[i]) })
      track('draw_complete', saved.current.reference.report_id)
    }
  }

  function start(e: PointerEvent<HTMLDivElement>) {
    if (drag.current || !e.isPrimary || (e.pointerType === 'mouse' && e.button !== 0)) return
    suppressClick.current = false
    drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, center, dx: 0, moved: false, frame: null }
  }

  function move(e: PointerEvent<HTMLDivElement>) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    const dx = e.clientX - d.x
    if (!d.moved) {
      if (Math.abs(dx) < 8 || Math.abs(dx) <= Math.abs(e.clientY - d.y)) return
      d.moved = true
      setDragging(true)
      e.currentTarget.setPointerCapture(e.pointerId)
    }
    e.preventDefault()
    d.dx = dx
    if (d.frame === null)
      d.frame = requestAnimationFrame(() => {
        d.frame = null
        if (drag.current === d) setCenter(wrap(d.center - d.dx / spacing, slots.length))
      })
  }

  function finish(e: PointerEvent<HTMLDivElement>, cancelled = false) {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    if (d.frame !== null) cancelAnimationFrame(d.frame)
    if (e.currentTarget.hasPointerCapture(d.id)) e.currentTarget.releasePointerCapture(d.id)
    if (!d.moved) {
      // Some mobile browsers omit the click on the first tap after a swipe.
      if (e.pointerType === 'touch') {
        suppressClick.current = true
        if (!cancelled && Math.hypot(e.clientX - d.x, e.clientY - d.y) < 8
          && e.target instanceof HTMLButtonElement && e.target.dataset.slot !== undefined) {
          select(Number(e.target.dataset.slot), e.target)
        }
      }
      return
    }
    setDragging(false)
    suppressClick.current = true
    const origin = Math.round(d.center)
    let next = Math.round(d.center - d.dx / spacing)
    if (next === origin && Math.abs(d.dx) >= 8) next = origin - Math.sign(d.dx)
    setCenter(wrap(cancelled ? origin : next, slots.length))
  }

  return (
    <>
      <div className="mn-stage-title mn-draw-prompt relative isolate grid items-center">
        <div className="mn-draw-intro min-w-0">
          <h2 id="mn-draw-title" tabIndex={-1}>
            {t.drawTitle}
          </h2>
        </div>
        <div className="mn-draw-portrait" aria-hidden="true" />
      </div>
      <div className="mn-spread-stage grid gap-1.5">
        <div className="mn-layout-options grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3">
          <label htmlFor="mn-spread-select">{t.layoutTitle}</label>
          <div className="mn-spread-select-wrap relative">
            <select
              id="mn-spread-select"
              className="cursor-pointer"
              value={spread}
              aria-description={layout.purpose}
              onChange={(e) => {
                saved.current?.cancel()
                saved.current = undefined
                setPicked([])
                setDeck(createDeck())
                setCenter(0)
                onSpread(e.target.value as Spread)
              }}
            >
              {groups.map(([group, keys]) => (
                <optgroup key={group} label={t.spreadGroups[group]} data-spread-group={group}>
                  {keys.map((key) => (
                    <option key={key} value={key} data-spread-option={key}>
                      {spreads[key][lang].name} · {t.cardCount(spreads[key].count)}
                    </option>
                  ))}
                </optgroup>
              ))}
            </select>
            <span aria-hidden="true">⌄</span>
          </div>
        </div>
      </div>
      <div
        className="mn-picked-selection grid justify-items-center gap-1.5"
        data-complete={complete}
        style={{ '--mn-pick-completion': picked.length / total } as CSSProperties}
      >
        <p className="mn-selected-count" id="mn-selected-count" role="status">
          {t.selectionStatus(picked.length, total)}
        </p>
        <div className="mn-pick-rail" aria-hidden="true" />
        <div ref={frames} className="mn-picked-tray flex justify-center" aria-hidden="true">
          {Array.from({ length: total }, (_, i) => (
            <div key={i} className="mn-picked-frame" data-picked-frame={i} data-filled={i < picked.length}>
              <span>☾</span>
            </div>
          ))}
        </div>
      </div>
      <div
        ref={wheel}
        className="mn-deck"
        id="mn-draw-deck"
        role="group"
        aria-label={t.deckLabel}
        style={{ '--mn-wheel-hit': `${spacing - 8}px` } as CSSProperties}
        data-dragging={dragging}
        onPointerDown={start}
        onPointerMove={move}
        onPointerUp={(e) => finish(e)}
        onPointerCancel={(e) => finish(e, true)}
        onLostPointerCapture={(e) => {
          // A touched card loses implicit capture when the deck takes over the swipe.
          if (e.target === e.currentTarget) finish(e, true)
        }}
        onPointerLeave={(e) => {
          if (drag.current?.id === e.pointerId && !drag.current.moved) drag.current = null
        }}
      >
        <div className="mn-wheel-cards absolute inset-0">
          {slots.map((slot, rank) => {
            const count = slots.length
            const offset = ((rank - center + count * 1.5) % count) - count / 2
            const x = offset * spacing
            const style = {
              '--mn-wheel-x': `${x}px`,
              '--mn-wheel-y': `${Math.min(71, (x * x) / (1.7 * width))}px`,
              '--mn-wheel-angle': `${(Math.atan(x / (width * 0.9)) * 180) / Math.PI}deg`,
              '--mn-wheel-depth': Math.round(offset) + 14,
            } as CSSProperties
            return (
              <button
                key={slot}
                type="button"
                className="mn-deck-card cursor-pointer"
                disabled={complete}
                data-action="draw-card"
                data-slot={slot}
                data-wheel-offset={offset}
                style={style}
                data-wheel-visible={Math.abs(x) <= width / 2 + 36}
                data-wheel-hit={Math.abs(x) + (spacing - 8) / 2 <= width / 2}
                aria-label={t.deckSlot(slot + 1)}
                aria-pressed={false}
                onClick={(e) => {
                  if (e.detail === 0 || !suppressClick.current) select(slot, e.currentTarget, e.detail === 0)
                }}
                onFocus={() => {
                  if (!drag.current) setCenter(rank)
                }}
                onKeyDown={(e) => {
                  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
                  e.preventDefault()
                  focusSlot(slots[wrap(rank + (e.key === 'ArrowLeft' ? -1 : 1), count)])
                }}
              >
                <span className="mn-deck-face" aria-hidden="true">
                  <span>☾</span>
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <div className="mn-draw-actions">
        <button
          ref={reveal}
          className="mn-primary mn-stage-cta flex w-full cursor-pointer items-center justify-center gap-2"
          type="button"
          data-action="ask-stage"
          aria-describedby="mn-selected-count"
          disabled={!complete}
          onClick={() => {
            const origins =
              reduced() || !Element.prototype.animate
                ? []
                : Array.from(frames.current!.children, (frame) => frame.getBoundingClientRect())
            onReveal(
              picked.map((i) => deck[i]),
              origins,
              saved.current,
            )
          }}
        >
          <span>{t.askStage}</span>
          <span aria-hidden="true">→</span>
        </button>
      </div>
    </>
  )
}
