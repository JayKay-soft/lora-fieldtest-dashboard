export function buildPin({ summary, fix, note, by, nowMs, stale = false }) {
  const acc = fix && fix.acc != null ? fix.acc : null;
  return {
    id: `${by}-${nowMs}`,
    t: nowMs,
    lat: fix ? fix.lat : null,
    lon: fix ? fix.lon : null,
    acc,
    lowAcc: acc != null && acc > 30,
    ready: !!(summary && summary.ready),
    note: note || "",
    by,
    sf: summary ? summary.sf : null,
    stale: !!stale,
  };
}

export function mergePins(current, incoming) {
  const m = new Map();
  for (const p of [...(current || []), ...(incoming || [])]) if (p && p.id && !m.has(p.id)) m.set(p.id, p);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

export function pinsMessage(pins) {
  return { v: 1, pins };
}
