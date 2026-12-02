// Step detection from the phone accelerometer (accelerationIncludingGravity); pure, no DOM.
// |a| is used, so phone orientation does not matter. Thresholds are starting values: tune on site.
const FAST_TAU_MS = 50;    // smooths sensor noise, keeps the ~2 Hz walking bounce
const SLOW_TAU_MS = 1000;  // tracks gravity (~9.8 m/s^2) as the baseline
const STEP_UP = 1.2;       // m/s^2 above baseline = a step peak
const REARM = 0.3;         // must fall back below this before the next step
const MIN_GAP_MS = 300;    // no faster than ~3 steps/s

export function createStepDetector() {
  return { fast: null, slow: null, t: null, armed: true, last: -Infinity };
}

/** Feed one sample; returns { d: next detector state, step: true when a step peak is detected }. */
export function stepFeed(d, tMs, ax, ay, az) {
  if (![ax, ay, az, tMs].every(Number.isFinite)) return { d, step: false };
  const m = Math.hypot(ax, ay, az);
  if (d.fast == null) return { d: { ...d, fast: m, slow: m, t: tMs }, step: false };
  const dt = Math.max(0, tMs - d.t);
  const fast = d.fast + (1 - Math.exp(-dt / FAST_TAU_MS)) * (m - d.fast);
  const slow = d.slow + (1 - Math.exp(-dt / SLOW_TAU_MS)) * (m - d.slow);
  const x = fast - slow;
  let { armed, last } = d, step = false;
  if (armed && x > STEP_UP && tMs - last >= MIN_GAP_MS) { step = true; armed = false; last = tMs; }
  else if (!armed && x < REARM) armed = true;
  return { d: { fast, slow, t: tMs, armed, last }, step };
}
