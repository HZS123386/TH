import { Hand, SmartphoneNfc } from 'lucide-react';
import type { CSSProperties } from 'react';
import type { useShakeToDraw } from './useShakeToDraw';

interface DrawStageProps {
  drawing: boolean;
  disabled?: boolean;
  durationMs: number;
  motion: ReturnType<typeof useShakeToDraw>;
  onDraw: () => void;
  onBrowserHelp?: () => void;
}

export function DrawStage({ drawing, disabled, durationMs, motion, onDraw, onBrowserHelp }: DrawStageProps) {
  return (
    <section
      className="draw-stage relative flex min-w-0 flex-col items-center justify-center"
      aria-label="抽签签筒"
      style={{ '--draw-duration': `${durationMs}ms` } as CSSProperties}
    >
      <div className="vessel-scene relative isolate flex w-full items-end justify-center">
        <div className="stage-floor" aria-hidden="true" />
        <button data-track="draw_vessel" className="vessel-trigger relative z-10 cursor-pointer" type="button" aria-label="点击签筒抽签" onClick={onDraw} disabled={drawing || disabled}>
          <span className={`vessel-motion${drawing ? ' is-drawing' : ''}`}>
            {drawing && <span className="rising-slip" aria-hidden="true">籤</span>}
            <img className="vessel-image" src="/assets/lot-vessel.webp" width={357} height={1050} alt="" draggable={false} />
            <span className="vessel-character" aria-hidden="true">灵签</span>
          </span>
        </button>
      </div>

      <div className="stage-actions relative z-20 max-w-full">
        <div className={`flex items-center justify-center gap-3 sm:gap-4${drawing ? ' invisible' : ''}`}>
          <button data-track="draw_hint" className="stage-action" type="button" onClick={onDraw} disabled={drawing || disabled}>
            <Hand size={17} strokeWidth={1.55} aria-hidden="true" />
            点击签筒
          </button>
          <span className="stage-separator" aria-hidden="true" />
          <button data-track={motion.enabled ? 'motion_off' : 'motion_on'} className="stage-action motion-action" type="button" aria-pressed={motion.enabled} onClick={motion.toggle} disabled={motion.requesting || drawing || disabled}>
            <SmartphoneNfc size={17} strokeWidth={1.55} aria-hidden="true" />
            {motion.enabled ? '关闭摇一摇' : '开启摇一摇'}
          </button>
        </div>
        <p className="pointer-events-none absolute inset-0 flex items-center justify-center whitespace-nowrap" role="status">
          {drawing && <span className="draw-prompt-text">摇签时，默念心中的问题</span>}
        </p>
      </div>
      <div className={`motion-feedback${motion.message ? ' has-message' : ''}${drawing ? ' invisible' : ''}`}>
        <p role="status">{motion.message}</p>
        {motion.needsBrowserHelp && onBrowserHelp && (
          <button type="button" data-track="motion_help" className="motion-help" onClick={onBrowserHelp}>
            查看外部浏览器打开方式
          </button>
        )}
      </div>
    </section>
  );
}
