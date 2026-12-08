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
  let frame = 0;
  let revealField = false;
  let previousInset = 0;
  const update = () => {
    frame = 0;
    const unzoomed = !viewport || viewport.scale === 1;
    const top = viewport?.offsetTop ?? 0;
    const inset = unzoomed && document.activeElement === field && viewport
      ? Math.max(0, window.innerHeight - top - viewport.height) : 0;
    if (inset !== previousInset) {
      previousInset = inset;
      step.style.setProperty('--city-keyboard', inset + 'px');
      // Wait for the keyboard padding to create scrollable space before moving the input.
      revealField = true;
      frame = window.requestAnimationFrame(update);
      return;
    }
    const list = step.querySelector<HTMLElement>('.astro-city-dropdown');
    if (list && unzoomed) {
      // Fixed controls may still report their pre-keyboard position during this resize frame.
      const footerTop = Math.min(footer.getBoundingClientRect().top, window.innerHeight - inset - footer.offsetHeight);
      let room = footerTop - list.getBoundingClientRect().top;
      if (revealField && document.activeElement === field && room < 100) {
        // Keep the input and the first results reachable above a short visual viewport.
        const distance = Math.min(100 - room, field.getBoundingClientRect().top - top - 4);
        if (distance > 0) {
          window.scrollBy(0, Math.ceil(distance));
          room = footerTop - list.getBoundingClientRect().top;
        }
      }
      const options = list.querySelector<HTMLElement>('.astro-city-options');
      if (options) {
        const css = getComputedStyle(list);
        const frameHeight = options.getBoundingClientRect().top - list.getBoundingClientRect().top
          + parseFloat(css.paddingBottom) + parseFloat(css.borderBottomWidth);
        list.style.setProperty('--city-options-height', Math.max(0, Math.floor(room - frameHeight)) + 'px');
      }
    } else if (list) list.style.removeProperty('--city-options-height');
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
    step.style.removeProperty('--city-keyboard');
  };
}
