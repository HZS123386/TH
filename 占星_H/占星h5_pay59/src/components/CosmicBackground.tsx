import { useEffect, useRef } from 'react';
import { observeMedia } from '../browser';

type Point = readonly [number, number];
type Constellation = {
  points: readonly Point[];
  paths: readonly (readonly number[])[];
  color: string;
};
type Star = {
  x: number;
  y: number;
  radius: number;
  opacity: number;
  phase: number;
  speed: number;
  color: string;
};
type Meteor = { x: number; y: number; start: number; duration: number; distance: number; tail: number };

// Decorative zodiac silhouettes, kept separate from the reading's calculated sky.
const CONSTELLATIONS = {
  aries: {
    points: [[0, 0.56], [0.47, 0.29], [0.75, 0.35], [0.86, 0.51]],
    paths: [[0, 1, 2, 3]], color: '192, 176, 246',
  },
  gemini: {
    points: [[0.16, 0.08], [0.55, 0.13], [0.22, 0.37], [0.61, 0.39], [0.11, 0.64], [0.34, 0.72], [0.58, 0.69], [0.83, 0.74], [0.02, 0.87], [0.35, 0.98], [0.51, 0.96], [0.96, 0.92]],
    paths: [[0, 2, 4, 8], [2, 5, 9], [1, 3, 6, 10], [3, 7, 11], [2, 3]], color: '154, 209, 222',
  },
  libra: {
    points: [[0.43, 0.05], [0.05, 0.39], [0.88, 0.35], [0.27, 0.76], [0.76, 0.87]],
    paths: [[0, 1, 2, 0], [1, 3], [2, 4]], color: '215, 194, 154',
  },
  scorpius: {
    points: [[0.12, 0.03], [0.02, 0.2], [0.23, 0.18], [0.35, 0.35], [0.42, 0.58], [0.55, 0.78], [0.76, 0.88], [0.95, 0.76], [0.94, 0.58], [0.8, 0.54]],
    paths: [[0, 2, 3, 4, 5, 6, 7, 8, 9], [1, 2]], color: '180, 163, 229',
  },
  taurus: {
    points: [[0.03, 0.04], [0.96, 0.13], [0.34, 0.49], [0.63, 0.44], [0.49, 0.65], [0.25, 0.9]],
    paths: [[0, 2, 4, 3, 1], [4, 5]], color: '167, 193, 224',
  },
} as const satisfies Record<string, Constellation>;

const DESKTOP_LAYOUT = [
  { shape: 'aries', x: 0.035, y: 0.17, size: 0.18 },
  { shape: 'gemini', x: 0.83, y: 0.13, size: 0.14 },
  { shape: 'libra', x: 0.025, y: 0.67, size: 0.15 },
  { shape: 'scorpius', x: 0.82, y: 0.66, size: 0.16 },
  { shape: 'taurus', x: 0.43, y: -0.06, size: 0.15 },
] as const;

const MOBILE_LAYOUT = [
  { shape: 'aries', x: -0.04, y: 0.17, size: 0.43 },
  { shape: 'gemini', x: 0.77, y: 0.38, size: 0.35 },
  { shape: 'libra', x: -0.07, y: 0.81, size: 0.42 },
] as const;

function seededRandom(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

export function CosmicBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvasElement = canvasRef.current;
    const drawingContext = canvasElement?.getContext('2d');
    if (!canvasElement || !drawingContext) return;
    const canvas = canvasElement;
    const context = drawingContext;

    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const meteorRandom = seededRandom(3927);
    let width = 0;
    let height = 0;
    let stars: Star[] = [];
    let meteors: Meteor[] = [];
    let elapsed = 0;
    let nextMeteor = 1600;
    let frame: number | null = null;
    let previousTime: number | null = null;
    let previousDraw = -Infinity;

    function drawStar(x: number, y: number, radius: number, color: string, opacity: number, sparkle = false) {
      context.fillStyle = `rgba(${color}, ${opacity})`;
      context.beginPath();
      context.arc(x, y, radius, 0, Math.PI * 2);
      context.fill();
      if (!sparkle) return;

      const glow = context.createRadialGradient(x, y, 0, x, y, radius * 5);
      glow.addColorStop(0, `rgba(${color}, ${opacity * 0.22})`);
      glow.addColorStop(1, `rgba(${color}, 0)`);
      context.fillStyle = glow;
      context.fillRect(x - radius * 5, y - radius * 5, radius * 10, radius * 10);
      context.strokeStyle = `rgba(${color}, ${opacity * 0.44})`;
      context.lineWidth = 0.6;
      context.beginPath();
      context.moveTo(x - radius * 3, y);
      context.lineTo(x + radius * 3, y);
      context.moveTo(x, y - radius * 3);
      context.lineTo(x, y + radius * 3);
      context.stroke();
    }

    function draw(time: number) {
      context.clearRect(0, 0, width, height);
      for (const star of stars) {
        const twinkle = 0.67 + Math.sin(time * star.speed + star.phase) * 0.33;
        drawStar(star.x, star.y, star.radius, star.color, star.opacity * twinkle, star.radius > 1.25);
      }

      const layout = width < 700 ? MOBILE_LAYOUT : DESKTOP_LAYOUT;
      layout.forEach((placement, index) => {
        const constellation: Constellation = CONSTELLATIONS[placement.shape];
        const size = Math.min(width * placement.size, height * 0.3, 250);
        const points = constellation.points.map(([x, y]) => [width * placement.x + x * size, height * placement.y + y * size] as const);
        context.strokeStyle = `rgba(${constellation.color}, 0.28)`;
        context.lineWidth = 0.85;
        context.lineJoin = 'round';
        context.beginPath();
        for (const path of constellation.paths) {
          path.forEach((point, step) => {
            const [x, y] = points[point];
            if (step === 0) context.moveTo(x, y);
            else context.lineTo(x, y);
          });
        }
        context.stroke();
        points.forEach(([x, y], point) => {
          const pulse = 0.7 + Math.sin(time * 0.00065 + point * 1.9 + index) * 0.15;
          drawStar(x, y, point % 3 === 0 ? 1.65 : 1.15, constellation.color, pulse, point % 3 === 0);
        });
      });

      if (motion.matches) return;
      for (const meteor of meteors) {
        const progress = Math.min(1, (time - meteor.start) / meteor.duration);
        const opacity = Math.sin(progress * Math.PI) * 0.8;
        const x = meteor.x + progress * meteor.distance * 0.83;
        const y = meteor.y + progress * meteor.distance * 0.56;
        const tail = meteor.tail * Math.min(1, progress * 4);
        const tailX = x - tail * 0.83;
        const tailY = y - tail * 0.56;
        const gradient = context.createLinearGradient(tailX, tailY, x, y);
        gradient.addColorStop(0, 'rgba(163, 161, 240, 0)');
        gradient.addColorStop(0.65, `rgba(179, 200, 244, ${opacity * 0.35})`);
        gradient.addColorStop(1, `rgba(241, 236, 220, ${opacity})`);
        context.strokeStyle = gradient;
        context.lineCap = 'round';
        context.beginPath();
        context.moveTo(tailX, tailY);
        context.lineTo(x, y);
        context.globalAlpha = 0.15;
        context.lineWidth = 5;
        context.stroke();
        context.globalAlpha = 1;
        context.lineWidth = 1.15;
        context.stroke();
        drawStar(x, y, 1.4, '244, 239, 224', opacity, true);
      }
    }

    function resize() {
      const bounds = canvas.getBoundingClientRect();
      width = bounds.width;
      height = bounds.height;
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      context.setTransform(ratio, 0, 0, ratio, 0, 0);

      const random = seededRandom(815);
      const colors = ['205, 210, 241', '175, 204, 224', '204, 184, 237', '224, 210, 177'];
      const count = Math.min(160, Math.max(45, Math.round(width * height / 11000)));
      stars = Array.from({ length: count }, () => {
        const x = random() * width;
        const y = random() * height;
        const central = x > width * 0.22 && x < width * 0.78;
        return {
          x, y, radius: 0.45 + random() * 0.95,
          opacity: (0.3 + random() * 0.5) * (central ? 0.68 : 1),
          phase: random() * Math.PI * 2, speed: 0.0005 + random() * 0.001,
          color: colors[Math.floor(random() * colors.length)],
        };
      });
      draw(motion.matches ? 0 : elapsed);
    }

    function animate(timestamp: number) {
      frame = null;
      if (document.hidden || motion.matches) return;
      // Use active time so returning to a tab never fast-forwards a meteor.
      if (previousTime !== null) elapsed += Math.min(timestamp - previousTime, 100);
      previousTime = timestamp;
      const sinceDraw = timestamp - previousDraw;
      if (sinceDraw >= 1000 / 30) {
        previousDraw = timestamp - (Number.isFinite(sinceDraw) ? sinceDraw % (1000 / 30) : 0);
        meteors = meteors.filter((meteor) => elapsed - meteor.start < meteor.duration);
        if (elapsed >= nextMeteor) {
          meteors.push({
            x: width * (0.08 + meteorRandom() * 0.58),
            y: height * (0.07 + meteorRandom() * 0.36),
            start: elapsed, duration: 1500 + meteorRandom() * 450,
            distance: Math.min(width * 0.65, 480), tail: Math.min(width * 0.42, 260),
          });
          nextMeteor = elapsed + 6000 + meteorRandom() * 4000;
        }
        draw(elapsed);
      }
      frame = window.requestAnimationFrame(animate);
    }

    function syncAnimation() {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = null;
      previousTime = null;
      previousDraw = -Infinity;
      meteors = [];
      nextMeteor = elapsed + 1600;
      if (document.hidden) return;
      draw(motion.matches ? 0 : elapsed);
      if (!motion.matches) frame = window.requestAnimationFrame(animate);
    }

    resize();
    syncAnimation();
    window.addEventListener('resize', resize);
    window.visualViewport?.addEventListener('resize', resize);
    document.addEventListener('visibilitychange', syncAnimation);
    const stopObserving = observeMedia(motion, syncAnimation);

    return () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      window.removeEventListener('resize', resize);
      window.visualViewport?.removeEventListener('resize', resize);
      document.removeEventListener('visibilitychange', syncAnimation);
      stopObserving();
    };
  }, []);

  return <div className="starfield" aria-hidden="true"><canvas ref={canvasRef} className="block h-full w-full" /></div>;
}
