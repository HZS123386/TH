export interface MetaBrowser {
  name: 'instagram' | 'facebook';
  platform: 'ios' | 'android' | 'other';
}

export function trackingOptedOut() {
  return navigator.doNotTrack === '1' || (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

export function isWeChat(userAgent: string) {
  return /\bMicroMessenger\b/i.test(userAgent);
}

export function browserPlatform(userAgent: string, maxTouchPoints = 0): MetaBrowser['platform'] {
  if (/Android/i.test(userAgent)) return 'android';
  if (/iPhone|iPad|iPod|\biOS\b|FBIOS/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)) return 'ios';
  return 'other';
}

export function detectMetaBrowser(userAgent: string, maxTouchPoints = 0): MetaBrowser | null {
  const name = /\bInstagram\b/i.test(userAgent) ? 'instagram'
    : /\b(?:FBAN|FBAV|FB_IAB|FB4A)\b/i.test(userAgent) ? 'facebook' : null;
  if (!name) return null;

  return { name, platform: browserPlatform(userAgent, maxTouchPoints) };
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
