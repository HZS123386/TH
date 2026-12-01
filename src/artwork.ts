import moon from './assets/moon.webp';
import astrologerPortrait from './assets/report-astral-oracle.webp';
import skyMoon from './assets/sky-moon.webp';
import skyMars from './assets/sky-mars.webp';
import skySaturn from './assets/sky-saturn.webp';
import type { PlanetId } from './reading';

export const artwork = {
  moon: { src: moon, alt: { th: 'พระจันทร์เสี้ยวสีทองท่ามกลางวงแหวนดวงดาว', 'zh-CN': '星盘中的金色弯月' } },
};

export const planetArtwork: Record<PlanetId, string> = { moon: skyMoon, mars: skyMars, saturn: skySaturn };

export { astrologerPortrait };
