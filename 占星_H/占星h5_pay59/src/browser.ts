export function observeMedia(query: MediaQueryList, change: (event: MediaQueryListEvent) => void) {
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }
  query.addListener(change);
  return () => query.removeListener(change);
}

export function followCityKeyboard(step: HTMLElement) {
  const viewport = window.visualViewport;
  const field = step.querySelector<HTMLInputElement>('.astro-city-field input')!;
  const footer = step.querySelector<HTMLElement>('.astro-origin-footer')!;
  let restingHeight = window.innerHeight;
  let frame = 0;
  let revealField = false;
  const update = () => {
    frame = 0;
    const focused = document.activeElement === field;
    if (!focused) restingHeight = window.innerHeight;
    if (viewport && Math.abs(viewport.scale - 1) > 0.01) {
      step.removeAttribute('data-city-keyboard');
      step.style.removeProperty('--city-keyboard');
      step.style.removeProperty('--city-options-height');
      return;
    }
    const top = viewport?.offsetTop ?? 0;
    const height = viewport?.height ?? window.innerHeight;
    // iOS shrinks the visual viewport. Some Android WebViews resize the layout viewport too.
    const keyboard = focused && Math.max(restingHeight, window.innerHeight) - height > 90;
    step.toggleAttribute('data-city-keyboard', keyboard);
    step.style.setProperty('--city-keyboard', (keyboard ? Math.max(0, window.innerHeight - height) : 0) + 'px');
    const bottom = keyboard ? top + height : Math.min(top + height, footer.getBoundingClientRect().top);
    const rect = field.getBoundingClientRect();
    // Reserve space before the first character, including the menu gap, border and padding.
    let room = bottom - rect.bottom - 28;
    if (revealField && focused && room < 160) {
      const distance = Math.min(160 - room, rect.top - top - 8);
      if (distance > 0) {
        window.scrollBy(0, Math.ceil(distance));
        room = bottom - field.getBoundingClientRect().bottom - 28;
      }
    }
    step.style.setProperty('--city-options-height', Math.max(48, Math.floor(room)) + 'px');
    revealField = false;
  };
  const schedule = () => {
    if (!frame) frame = window.requestAnimationFrame(update);
  };
  const resize = () => { revealField = true; schedule(); };
  viewport?.addEventListener('resize', resize);
  viewport?.addEventListener('scroll', schedule);
  window.addEventListener('resize', resize);
  window.addEventListener('scroll', schedule);
  step.addEventListener('focusin', resize);
  step.addEventListener('focusout', schedule);
  resize();
  return () => {
    window.cancelAnimationFrame(frame);
    viewport?.removeEventListener('resize', resize);
    viewport?.removeEventListener('scroll', schedule);
    window.removeEventListener('resize', resize);
    window.removeEventListener('scroll', schedule);
    step.removeEventListener('focusin', resize);
    step.removeEventListener('focusout', schedule);
    step.removeAttribute('data-city-keyboard');
    step.style.removeProperty('--city-options-height');
    step.style.removeProperty('--city-keyboard');
  };
}
