// Pair a LoRa result with the nearest GPS fix (by time); pure, no DOM.
export function pairGps(fixes, tMs, maxGapMs = 3000) {
  let best = null, bestGap = Infinity;
  for (const f of fixes || []) {
    const gap = Math.abs(f.t - tMs);
    if (gap < bestGap) { best = f; bestGap = gap; }
  }
  return best && bestGap <= maxGapMs ? best : null;
}

// Walker t is null until SNTP syncs -> fall back to arrival time.
export function effectiveTime(msg, arrivalMs) {
  return (msg && msg.t) ?? arrivalMs;
}

// ---- indoor drift filtering ----
export const MAX_ACC_M = 30;     // fixes worse than this are not drawn or paired
const TRACK_MIN_STEP_M = 5;      // never extend the track for moves below this

/** A fix good enough to draw/pair: known accuracy <= 30 m. */
export function usableFix(f, maxAcc = MAX_ACC_M) {
  return !!f && typeof f.acc === "number" && f.acc <= maxAcc && Number.isFinite(f.lat) && Number.isFinite(f.lon);
}

/** Great-circle distance in metres (haversine). */
export function distanceM(a, b) {
  const R = 6371000, rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad, dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/** Extend the track only when the move is bigger than the fix's accuracy (min 5 m): no zigzag while standing still. */
export function shouldExtendTrack(last, fix) {
  if (!last) return true;
  return distanceM(last, fix) > Math.max(fix.acc || 0, TRACK_MIN_STEP_M);
}

/** Most accurate usable fix in the last windowMs, or null. */
export function bestFix(fixes, nowMs, windowMs = 15000) {
  let best = null;
  for (const f of fixes || []) {
    if (nowMs - f.t > windowMs || nowMs < f.t - 1000) continue;
    if (typeof f.acc !== "number" || !Number.isFinite(f.lat)) continue;
    if (!best || f.acc < best.acc) best = f;
  }
  return best;
}
