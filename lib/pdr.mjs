// Pedestrian dead reckoning: start from the stand, add one step length per step in the compass direction,
// pull towards GPS now and then. Pure, no DOM. All constants are starting values (not measured on site).
import { usableFix } from "./gps.mjs?v=1202-1222";

export const STEP_M = 0.7;          // assumed step length
const HEADING_ERR_DEG = 15;          // assumed compass error near buildings/steel
const STEP_LEN_ERR = 0.1;            // assumed step length error (10 %)
const GROW_PER_M = Math.hypot(Math.sin(HEADING_ERR_DEG * Math.PI / 180), STEP_LEN_ERR); // ~0.28 m per m walked
const GPS_MIN_GAP_MS = 5000;         // fixes ~1 s apart share their error (tau ~10 s measured): pull at most every 5 s
const M_PER_DEG_LAT = 110540, M_PER_DEG_LON = 111320;

/** Start walking from a known spot: { lat, lon, acc } (acc = the stand's collective accuracy). */
export function createPdr(start, tMs) {
  return { lat: start.lat, lon: start.lon, sigma: start.acc, lastGps: tMs, steps: 0 };
}

/** One step towards headingDeg (0 = north, 90 = east). Error grows linearly: a compass bias does not average out. */
export function pdrStep(p, headingDeg, stepM = STEP_M) {
  if (!Number.isFinite(headingDeg)) return p;
  const h = headingDeg * Math.PI / 180;
  return {
    ...p,
    lat: p.lat + (stepM * Math.cos(h)) / M_PER_DEG_LAT,
    lon: p.lon + (stepM * Math.sin(h)) / (M_PER_DEG_LON * Math.cos(p.lat * Math.PI / 180)),
    sigma: p.sigma + GROW_PER_M * stepM,
    steps: p.steps + 1,
  };
}

/** Kalman-style pull towards a GPS fix: gain P/(P+R) with P = sigma^2, R = acc^2; at most once per 5 s. */
export function pdrGps(p, fix) {
  if (!usableFix(fix) || fix.t - p.lastGps < GPS_MIN_GAP_MS) return p;
  const P = p.sigma ** 2, R = fix.acc ** 2, k = P / (P + R);
  return { ...p, lat: p.lat + k * (fix.lat - p.lat), lon: p.lon + k * (fix.lon - p.lon), sigma: Math.sqrt(P * (1 - k)), lastGps: fix.t };
}

/**
 * Compass heading (0-360, clockwise from north) from Android 'deviceorientationabsolute' angles.
 * Flat-ish phone (|beta| < 45): the top of the phone, 360 - alpha. Upright: where the back of the phone faces
 * (W3C DeviceOrientation spec, compass heading example). screenAngle = screen.orientation.angle.
 */
export function headingFromOrientation(alpha, beta, gamma, screenAngle = 0) {
  if (![alpha, beta, gamma].every(Number.isFinite)) return null;
  let h;
  if (Math.abs(beta) < 45) h = 360 - alpha;
  else {
    const r = Math.PI / 180, x = beta * r, y = gamma * r, z = alpha * r;
    const cX = Math.cos(x), cY = Math.cos(y), cZ = Math.cos(z), sX = Math.sin(x), sY = Math.sin(y), sZ = Math.sin(z);
    const vx = -cZ * sY - sZ * sX * cY, vy = -sZ * sY + cZ * sX * cY;
    h = Math.atan2(vx, vy) / r;
  }
  return (((h + (screenAngle || 0)) % 360) + 360) % 360;
}

/** Circular smoothing of compass readings (unit-vector EMA), so 359 and 1 average to 0. */
export function createHeading() { return { x: 0, y: 0, deg: null }; }
export function headingFeed(h, deg, alpha = 0.2) {
  if (!Number.isFinite(deg)) return h;
  const r = deg * Math.PI / 180;
  const first = h.deg == null;
  const x = first ? Math.sin(r) : h.x + alpha * (Math.sin(r) - h.x);
  const y = first ? Math.cos(r) : h.y + alpha * (Math.cos(r) - h.y);
  return { x, y, deg: ((Math.atan2(x, y) * 180 / Math.PI) + 360) % 360 };
}
