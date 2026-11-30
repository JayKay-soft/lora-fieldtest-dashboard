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
