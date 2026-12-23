import { useLayoutEffect, useRef } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent, UIEvent } from 'react';

import { trackUi } from '../campaign';

type Option = { value: number; label: string };
type Props = { metric: 'date_year' | 'date_month' | 'date_day' | 'time_hour' | 'time_minute' | 'time_period'; label: string; value: number; options: Option[]; onChange: (value: number) => void };
type MouseDrag = { startY: number; startTop: number; moved: boolean };

function rowHeight(wheel: HTMLDivElement) {
  return wheel.clientHeight / 3;
}

export function DateWheel({ metric, label, value, options, onChange }: Props) {
  const lastMove = useRef(0);
  const wheelRef = useRef<HTMLDivElement>(null);
  const indexAtCenter = useRef(-1);
  const snapRequested = useRef(false);
  const dragRef = useRef<MouseDrag | null>(null);
  const ignoreClick = useRef(false);
  const selectedIndex = options.findIndex((option) => option.value === value);

  useLayoutEffect(() => {
    const wheel = wheelRef.current;
    if (wheel && indexAtCenter.current !== selectedIndex) {
      indexAtCenter.current = selectedIndex;
      snapRequested.current = true;
      wheel.scrollTop = selectedIndex * rowHeight(wheel);
    }
  }, [selectedIndex]);

  useLayoutEffect(() => {
    const wheel = wheelRef.current;
    if (!wheel) return;
    let height = wheel.clientHeight;
    const align = () => {
      if (!wheel.clientHeight || height === wheel.clientHeight) return;
      height = wheel.clientHeight;
      snapRequested.current = true;
      wheel.scrollTop = Math.max(0, indexAtCenter.current) * rowHeight(wheel);
    };
    if (typeof ResizeObserver === 'function') {
      const observer = new ResizeObserver(align);
      observer.observe(wheel);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', align);
    return () => window.removeEventListener('resize', align);
  }, []);

  function updateSelection(index: number) {
    if (index === indexAtCenter.current) return;
    indexAtCenter.current = index;
    // A swipe can cross dozens of rows. Count the gesture, never the selected value.
    const now = Date.now();
    if (now - lastMove.current > 350) trackUi(metric);
    lastMove.current = now;
    onChange(options[index].value);
  }

  function limitIndex(index: number) {
    return Math.min(options.length - 1, Math.max(0, index));
  }

  function chooseIndex(wheel: HTMLDivElement, index: number) {
    const target = limitIndex(index);
    snapRequested.current = true;
    wheel.scrollTop = target * rowHeight(wheel);
    updateSelection(target);
  }

  function readScroll(event: UIEvent<HTMLDivElement>) {
    const wheel = event.currentTarget;
    const height = rowHeight(wheel);
    if (!height) return;
    const visibleIndex = limitIndex(Math.round(wheel.scrollTop / height));
    // A previous native wheel gesture can still emit scroll events after a fixed selection.
    if (snapRequested.current) {
      if (visibleIndex !== indexAtCenter.current) wheel.scrollTop = indexAtCenter.current * height;
      return;
    }
    updateSelection(visibleIndex);
  }

  function handleKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const targets: Record<string, number> = {
      ArrowUp: selectedIndex + 1,
      ArrowDown: selectedIndex - 1,
      PageUp: selectedIndex + 10,
      PageDown: selectedIndex - 10,
      Home: 0,
      End: options.length - 1,
    };
    const target = targets[event.key];
    if (typeof target !== 'number') return;
    event.preventDefault();
    chooseIndex(event.currentTarget, target);
  }

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    ignoreClick.current = false;
    snapRequested.current = false;
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    const wheel = event.currentTarget;
    dragRef.current = { startY: event.clientY, startTop: wheel.scrollTop, moved: false };
    wheel.setPointerCapture(event.pointerId);
  }

  function moveDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    if (!drag || event.pointerType !== 'mouse') return;
    const delta = drag.startY - event.clientY;
    if (!drag.moved && Math.abs(delta) < 4) return;
    drag.moved = true;
    event.currentTarget.dataset.dragging = 'true';
    event.currentTarget.scrollTop = drag.startTop + delta;
  }

  function finishDrag(event: PointerEvent<HTMLDivElement>) {
    const drag = dragRef.current;
    dragRef.current = null;
    if (!drag?.moved) return;
    const wheel = event.currentTarget;
    ignoreClick.current = true;
    chooseIndex(wheel, Math.round(wheel.scrollTop / rowHeight(wheel)));
    delete wheel.dataset.dragging;
  }

  function clickRow(event: MouseEvent<HTMLDivElement>) {
    if (ignoreClick.current) {
      ignoreClick.current = false;
      return;
    }
    const wheel = event.currentTarget;
    const y = event.clientY - wheel.getBoundingClientRect().top;
    const index = Math.floor((wheel.scrollTop + y) / rowHeight(wheel)) - 1;
    if (index >= 0 && index < options.length) chooseIndex(wheel, index);
  }

  return (
    <div className="date-wheel-column">
      <span className="date-wheel-label" aria-hidden="true">{label}</span>
      <div ref={wheelRef} className="date-wheel" role="spinbutton" tabIndex={0} aria-label={label}
        aria-valuemin={options[0].value} aria-valuemax={options[options.length - 1].value}
        aria-valuenow={value} aria-valuetext={options[selectedIndex].label}
        onScroll={readScroll} onKeyDown={handleKey} onClick={clickRow}
        onWheel={() => { snapRequested.current = false; }}
        onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={finishDrag}
        onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}>
        {options.map((option, index) => (
          <span key={option.value} className="date-wheel-value" aria-hidden="true" data-selected={index === selectedIndex}>
            {option.label}
          </span>
        ))}
      </div>
    </div>
  );
}
