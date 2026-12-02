export function observeMedia(query: MediaQueryList, change: (event: MediaQueryListEvent) => void) {
  if (typeof query.addEventListener === 'function') {
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }
  query.addListener(change);
  return () => query.removeListener(change);
}

export function followCityKeyboard() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  const update = () => {
    const keyboard = document.activeElement?.matches('.astro-city-field input') && viewport.scale === 1;
    const inset = keyboard ? Math.max(0, window.innerHeight - viewport.offsetTop - viewport.height) : 0;
    document.documentElement.style.setProperty('--city-keyboard', inset + 'px');
  };
  viewport.addEventListener('resize', update);
  viewport.addEventListener('scroll', update);
  document.addEventListener('focusin', update);
  document.addEventListener('focusout', update);
  update();
  return () => {
    viewport.removeEventListener('resize', update);
    viewport.removeEventListener('scroll', update);
    document.removeEventListener('focusin', update);
    document.removeEventListener('focusout', update);
    document.documentElement.style.removeProperty('--city-keyboard');
  };
}
