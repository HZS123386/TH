import type { Language } from '../content'

const pixelId = '3066242873717743'

type Pixel = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void
  queue: unknown[][]
  push: Pixel
  loaded: boolean
  version: string
  disablePushState: boolean
}

declare global {
  interface Window { fbq?: Pixel; _fbq?: Pixel }
  interface Navigator { globalPrivacyControl?: boolean }
}

function allowed() {
  return location.origin === 'https://fatetarot.top'
    && !navigator.globalPrivacyControl && navigator.doNotTrack !== '1'
}

export function startMiraPixel() {
  try {
    if (!allowed()) return
    if (!window.fbq) {
      const fbq = function (...args: unknown[]) {
        if (fbq.callMethod) fbq.callMethod(...args)
        else fbq.queue.push(args)
      } as Pixel
      fbq.push = fbq
      fbq.loaded = true
      fbq.version = '2.0'
      fbq.queue = []
      window.fbq = window._fbq = fbq
      const script = document.createElement('script')
      script.async = true
      script.src = 'https://connect.facebook.net/en_US/fbevents.js'
      document.head.appendChild(script)
    }
    window.fbq.disablePushState = true
    window.fbq('set', 'autoConfig', false, pixelId)
    window.fbq('init', pixelId)
    sendPixel(window.fbq, 'PageView')
  } catch { /* The chat must also load when third-party scripts are blocked. */ }
}

export function trackMiraUnlock(language: Language) {
  try {
    // Meta rule 1119642851128797 already sends AddToCart for the Thai unlock button.
    if (language !== 'zh' || !allowed() || !window.fbq?.callMethod) return
    sendPixel(window.fbq, 'AddToCart')
  } catch { /* Tracking cannot block checkout. */ }
}

function sendPixel(fbq: Pixel, event: 'PageView' | 'AddToCart') {
  const publicPage = !location.hash && [...new URLSearchParams(location.search).keys()]
    .every(key => /^(?:lang|utm_\w+|fbclid|ad_id|adset_id|campaign_id)$/.test(key))
  if (publicPage) {
    fbq('trackSingle', pixelId, event)
    return
  }
  // Keep private report references out of both the event URL and the referrer.
  const endpoint = new URL('https://www.facebook.com/tr')
  endpoint.search = new URLSearchParams({
    id: pixelId, ev: event, noscript: '1', dl: location.origin + '/tarot/mira/',
    eid: crypto.randomUUID(), ts: String(Date.now()),
  }).toString()
  void fetch(endpoint, { mode: 'no-cors', credentials: 'omit', cache: 'no-store', keepalive: true, referrerPolicy: 'no-referrer' })
    .catch(() => {})
}
