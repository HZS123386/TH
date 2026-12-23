type Vector = readonly [number, number, number];

export interface MotionSample {
  acceleration: DeviceMotionEventAcceleration | null;
  accelerationIncludingGravity: DeviceMotionEventAcceleration | null;
}

function vector(reading: DeviceMotionEventAcceleration | null): Vector | null {
  if (!reading || ![reading.x, reading.y, reading.z].some(Number.isFinite)) return null;
  return [axis(reading.x), axis(reading.y), axis(reading.z)];
}

function axis(value: number | null) {
  return value !== null && Number.isFinite(value) ? value : 0;
}

export function hasMotionData(sample: MotionSample) {
  const linear = vector(sample.acceleration);
  const raw = vector(sample.accelerationIncludingGravity);
  return (linear !== null && Math.hypot(...linear) > 0.1) || (raw !== null && Math.hypot(...raw) > 0.1);
}

export function createShakeDetector() {
  let gravity: Vector | null = null;
  let peak: { vector: Vector; time: number } | null = null;

  return function detect(sample: MotionSample, time: number) {
    const linear = vector(sample.acceleration);
    const raw = vector(sample.accelerationIncludingGravity);
    let motion = linear;

    if (raw) {
      const previous = gravity ?? raw;
      gravity = [
        previous[0] * 0.85 + raw[0] * 0.15,
        previous[1] * 0.85 + raw[1] * 0.15,
        previous[2] * 0.85 + raw[2] * 0.15,
      ];
      const residual: Vector = [raw[0] - gravity[0], raw[1] - gravity[1], raw[2] - gravity[2]];
      if (!motion || Math.hypot(...residual) > Math.hypot(...motion)) motion = residual;
    }

    if (!motion || Math.hypot(...motion) < 10.5) return false;
    if (!peak || time - peak.time > 680) {
      peak = { vector: motion, time };
      return false;
    }

    const alignment = peak.vector[0] * motion[0] + peak.vector[1] * motion[1] + peak.vector[2] * motion[2];
    if (time - peak.time < 65 || alignment >= 0) return false;

    peak = null;
    return true;
  };
}
