import { useEffect, useRef, useState } from 'react';
import { useLanguage } from './Language';
import { createShakeDetector, hasMotionData } from './shake';

type MotionState = 'off' | 'requesting' | 'waiting' | 'ready' | 'insecure' | 'denied' | 'unavailable';

const PERMISSION_TIMEOUT_MS = 8000;
const SENSOR_TIMEOUT_MS = 5200;

const messages: Partial<Record<MotionState, [string, string, string]>> = {
  requesting: ["正在等待动作感应权限。你也可以直接点签筒。","กำลังรอสิทธิ์เข้าถึงการเคลื่อนไหว หรือแตะกระบอกได้เลย","Waiting for motion access. You can also tap the cup."],
  waiting: ["正在连接动作感应，请轻轻摇一下手机。","กำลังเชื่อมต่อเซ็นเซอร์ ลองเขย่าโทรศัพท์เบา ๆ","Connecting to the sensor. Gently shake your phone."],
  ready: ["感应已开启，轻轻摇动手机即可抽签。","เปิดการเขย่าแล้ว เขย่าโทรศัพท์เบา ๆ เพื่อเสี่ยงเซียมซี","Shake is on. Gently shake your phone to draw."],
  insecure: ["摇手机需要受信任的 HTTPS 页面。你可以直接点签筒。","การเขย่าต้องใช้หน้า HTTPS ที่เชื่อถือได้ คุณแตะกระบอกได้เลย","Shaking requires a trusted HTTPS page. Tap the cup instead."],
  denied: ["请在浏览器中允许动作感应，或直接点签筒。","อนุญาตให้เบราว์เซอร์เข้าถึงการเคลื่อนไหว หรือแตะกระบอก","Allow motion in your browser or tap the cup."],
  unavailable: ["当前设备未提供动作感应。你可以直接点签筒。","อุปกรณ์นี้ตรวจจับการเขย่าไม่ได้ แตะกระบอกเพื่อเสี่ยงเซียมซี","Motion is unavailable on this device. Tap the cup to draw."],
};

export function useShakeToDraw(active: boolean, onShake: () => void) {
  const { text } = useLanguage();
  const [state, setState] = useState<MotionState>('off');
  const current = useRef({ active, onShake });
  const permissionAttempt = useRef(0);
  const enabled = state === 'waiting' || state === 'ready';

  useEffect(() => { current.current = { active, onShake }; }, [active, onShake]);
  useEffect(() => () => { permissionAttempt.current += 1; }, []);

  useEffect(() => {
    if (state !== 'requesting') return;
    let timeout: number | undefined;

    function watchPermission() {
      window.clearTimeout(timeout);
      if (!document.hidden) {
        timeout = window.setTimeout(() => setState('unavailable'), PERMISSION_TIMEOUT_MS);
      }
    }

    watchPermission();
    document.addEventListener('visibilitychange', watchPermission);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener('visibilitychange', watchPermission);
    };
  }, [state]);

  useEffect(() => {
    if (!enabled) return;
    let detect = createShakeDetector();
    let composing = false;
    const resetMotion = () => { detect = createShakeDetector(); };
    const startComposition = () => { composing = true; resetMotion(); };
    const endComposition = () => { composing = false; resetMotion(); };
    let connected = false;
    let timeout: number | undefined;

    function connect() {
      window.clearTimeout(timeout);
      connected = false;
      detect = createShakeDetector();
      if (document.hidden) return;
      setState('waiting');
      timeout = window.setTimeout(() => setState('unavailable'), SENSOR_TIMEOUT_MS);
    }

    function restore(event: PageTransitionEvent) {
      if (event.persisted) connect();
    }

    function handle(event: DeviceMotionEvent) {
      if (document.hidden || !hasMotionData(event)) return;
      if (!connected) {
        connected = true;
        window.clearTimeout(timeout);
        setState('ready');
      }
      const { active, onShake } = current.current;
      if (!active || composing || document.activeElement?.matches('textarea, input:not([type=radio]):not([type=checkbox]), select, [contenteditable=true]')) {
        resetMotion();
        return;
      }
      if (detect(event, performance.now())) onShake();
    }

    connect();
    window.addEventListener('devicemotion', handle);
    window.addEventListener('pageshow', restore);
    document.addEventListener('focusin', resetMotion);
    document.addEventListener('focusout', endComposition);
    document.addEventListener('compositionstart', startComposition);
    document.addEventListener('compositionend', endComposition);
    document.addEventListener('visibilitychange', connect);
    return () => {
      window.clearTimeout(timeout);
      window.removeEventListener('devicemotion', handle);
      window.removeEventListener('pageshow', restore);
      document.removeEventListener('focusin', resetMotion);
      document.removeEventListener('focusout', endComposition);
      document.removeEventListener('compositionstart', startComposition);
      document.removeEventListener('compositionend', endComposition);
      document.removeEventListener('visibilitychange', connect);
    };
  }, [enabled]);

  async function toggle() {
    if (state === 'requesting') return;
    const attempt = ++permissionAttempt.current;
    if (enabled) {
      setState('off');
      return;
    }

    if (!window.isSecureContext) {
      setState('insecure');
      return;
    }

    const motion = window.DeviceMotionEvent as (typeof DeviceMotionEvent & {
      requestPermission?: () => Promise<'granted' | 'denied'>;
    }) | undefined;

    if (!motion && !('ondevicemotion' in window)) {
      setState('unavailable');
      return;
    }

    try {
      if (typeof motion?.requestPermission === 'function') {
        setState('requesting');
        const permission = await motion.requestPermission();
        if (attempt !== permissionAttempt.current) return;
        if (permission !== 'granted') {
          setState('denied');
          return;
        }
      }
      setState('waiting');
    } catch {
      if (attempt === permissionAttempt.current) setState('denied');
    }
  }

  return {
    enabled,
    toggle,
    requesting: state === 'requesting',
    needsBrowserHelp: state === 'denied' || state === 'unavailable' || state === 'insecure',
    message: messages[state] ? text(...messages[state]) : '',
  };
}
