import { describe, expect, it } from 'vitest';
import { createShakeDetector, hasMotionData, type MotionSample } from './shake';

function sample(x: number, gravityOnly = false): MotionSample {
  return {
    acceleration: gravityOnly ? null : { x, y: 0, z: 0 },
    accelerationIncludingGravity: { x, y: 0, z: 9.8 },
  };
}

describe('摇签手势', () => {
  it('不会把 WebView 返回的空值或全零数据当成感应已开启', () => {
    expect(hasMotionData({ acceleration: null, accelerationIncludingGravity: null })).toBe(false);
    expect(hasMotionData({ acceleration: { x: 0, y: 0, z: 0 }, accelerationIncludingGravity: { x: 0, y: 0, z: 0 } })).toBe(false);
    expect(hasMotionData(sample(0))).toBe(true);
  });

  it('识别短时间内一对方向相反的加速信号', () => {
    const detect = createShakeDetector();
    expect(detect(sample(15), 100)).toBe(false);
    expect(detect(sample(-15), 210)).toBe(true);
    expect(detect(sample(15), 330)).toBe(false);
  });

  it('从含重力数据中识别摇动', () => {
    const detect = createShakeDetector();
    expect(detect(sample(0, true), 0)).toBe(false);
    expect(detect(sample(18, true), 120)).toBe(false);
    expect(detect(sample(-18, true), 260)).toBe(true);
  });

  it('忽略静止、同向移动和相隔太远的动作', () => {
    const detect = createShakeDetector();
    expect(detect(sample(0), 0)).toBe(false);
    expect(detect(sample(20), 100)).toBe(false);
    expect(detect(sample(18), 220)).toBe(false);
    expect(detect(sample(-20), 900)).toBe(false);
  });
});
