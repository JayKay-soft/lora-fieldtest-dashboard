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

// ---- standing-still average (pin position) ----
const AVG_RESET_MIN_M = 5;
const AVG_RESET_RUN = 3; // far fixes in a row before we believe the reporter moved

function startAvg(fixes) {
  let w = 0, lat = 0, lon = 0, acc = Infinity;
  for (const f of fixes) {
    const fw = 1 / Math.max(f.acc, 0.5) ** 2;
    w += fw; lat += f.lat * fw; lon += f.lon * fw; acc = Math.min(acc, f.acc);
  }
  const last = fixes[fixes.length - 1];
  return { lat: lat / w, lon: lon / w, w, n: fixes.length, acc, t: last.t, anchor: { lat: fixes[0].lat, lon: fixes[0].lon }, far: [] };
}

/**
 * Weighted (1/acc^2) mean of usable fixes since the reporter stopped moving.
 * "Far" = farther than max(acc, 5 m) from where this set started (anchor), so a slow walk is noticed.
 * A single far fix is skipped (multipath outlier); 3 far fixes in a row restart the average from them.
 * acc is the best single-fix accuracy (errors are correlated while standing still).
 */
export function updateStillAvg(avg, fix) {
  if (!usableFix(fix)) return avg;
  if (!avg) return startAvg([fix]);
  const far = distanceM(avg.anchor, fix) > Math.max(fix.acc, AVG_RESET_MIN_M);
  if (far) {
    const run = [...avg.far, fix];
    return run.length >= AVG_RESET_RUN ? startAvg(run) : { ...avg, far: run };
  }
  const fw = 1 / Math.max(fix.acc, 0.5) ** 2, W = avg.w + fw;
  return {
    lat: (avg.lat * avg.w + fix.lat * fw) / W,
    lon: (avg.lon * avg.w + fix.lon * fw) / W,
    w: W, n: avg.n + 1, acc: Math.min(avg.acc, fix.acc), t: fix.t, anchor: avg.anchor, far: [],
  };
}

/** The average as a fix for a pin, or null when missing or older than maxAgeMs. */
export function avgFix(avg, nowMs, maxAgeMs = 15000) {
  if (!avg || nowMs - avg.t > maxAgeMs) return null;
  return { lat: avg.lat, lon: avg.lon, acc: avg.acc, n: avg.n };
}

// ---- "you are here" dot, Google-Maps style ----
const SHOWN_MIN_STEP_M = 2; // redraw only when the centre or radius changes by at least this much

/**
 * Where to draw the dot + accuracy circle.
 * Centre = the standing-still average (updateStillAvg), so drift, accuracy swings, a single outlier
 * and > 30 m fixes never move it; it follows only after 3 far fixes in a row (a real walk).
 * Before any usable fix exists, show the raw fix so the viewer sees something.
 * Returns the same object when nothing changed by >= 2 m, so the caller can skip the redraw.
 */
export function nextShownFix(shown, avg, fix) {
  let target = null;
  if (avg) target = { lat: avg.lat, lon: avg.lon, acc: avg.acc };
  else if (fix && Number.isFinite(fix.lat) && Number.isFinite(fix.lon) && typeof fix.acc === "number") target = { lat: fix.lat, lon: fix.lon, acc: fix.acc };
  if (!target) return shown;
  if (!shown) return target;
  if (distanceM(shown, target) >= SHOWN_MIN_STEP_M || Math.abs(shown.acc - target.acc) >= SHOWN_MIN_STEP_M) return target;
  return shown;
}
