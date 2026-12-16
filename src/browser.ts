export interface MetaBrowser {
  name: 'instagram' | 'facebook';
  platform: 'ios' | 'android' | 'other';
}

export function detectMetaBrowser(userAgent: string, maxTouchPoints = 0): MetaBrowser | null {
  const name = /\bInstagram\b/i.test(userAgent) ? 'instagram'
    : /\b(?:FBAN|FBAV|FB_IAB|FB4A)\b/i.test(userAgent) ? 'facebook' : null;
  if (!name) return null;

  const ios = /iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1);
  const platform = /Android/i.test(userAgent) ? 'android' : ios ? 'ios' : 'other';
  return { name, platform };
}

export function visualBounds() {
  const layoutHeight = document.documentElement.clientHeight || window.innerHeight;
  const viewport = window.visualViewport;
  if (!viewport || !(viewport.height > 0) || Math.abs(viewport.scale - 1) > 0.02) {
    return { height: layoutHeight, top: 0, bottom: 0 };
  }

  const height = Math.min(viewport.height, layoutHeight);
  // Meta can report a toolbar offset with a full-height viewport.
  const top = Math.max(0, Math.min(viewport.offsetTop || 0, layoutHeight - height));
  return { height, top, bottom: layoutHeight - height - top };
}
