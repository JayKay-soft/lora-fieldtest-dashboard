// Group LoRa results into map dots; pure, no DOM.
// A result belongs to the stand (standing-still set) of the GPS fix it was paired with.
import { hexCell, cellSummary } from "./hex.mjs?v=1202-1203";

export const STILL_MIN_FIXES = 5; // a stand with fewer fixes is a walk: bin by 10 m hex cell instead

/**
 * results: [{ t, sf, ok, sid, lat, lon }] (lat/lon = paired raw fix)
 * stands:  Map sid -> { lat, lon, acc, n }
 * pins:    pin list; a pin with standId places that stand's dot at the pin (follows a moved pin)
 * Returns [{ key, lat, lon, sf: { [sf]: { ok, total } }, pinId }].
 */
/** Follow "merged into" links: a stand that turned out to be an earlier spot answers with that spot's id. */
export function canonicalStand(stands, sid) {
  let id = sid;
  for (let i = 0; i < 20 && id != null; i++) {
    const st = stands.get(id);
    if (!st || st.mergedInto == null) return id;
    id = st.mergedInto;
  }
  return id;
}

export function groupResults(results, stands, pins) {
  const pinOf = new Map();
  for (const p of pins || []) {
    if (!p || p.standId == null || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) continue;
    const id = canonicalStand(stands, p.standId);
    if (!pinOf.has(id)) pinOf.set(id, p); // first (oldest) pin of a spot places it
  }
  const groups = new Map();
  for (const r0 of results || []) {
    const r = { ...r0, sid: r0.sid != null ? canonicalStand(stands, r0.sid) : null };
    const st = r.sid != null ? stands.get(r.sid) : null;
    const pin = r.sid != null ? pinOf.get(r.sid) : null;
    let key, lat, lon, pinId = null;
    if (pin) { key = "s:" + r.sid; lat = pin.lat; lon = pin.lon; pinId = pin.id; }
    else if (st && st.n >= STILL_MIN_FIXES && Number.isFinite(st.lat)) { key = "s:" + r.sid; lat = st.lat; lon = st.lon; }
    else { const h = hexCell(r.lat, r.lon); key = "h:" + h.id; lat = h.lat; lon = h.lon; }
    let g = groups.get(key);
    if (!g) { g = { key, lat, lon, sf: {}, pinId }; groups.set(key, g); }
    const s = g.sf[r.sf] || (g.sf[r.sf] = { ok: 0, total: 0 });
    s.total++; if (r.ok) s.ok++;
  }
  return [...groups.values()];
}

/** Walking cells that all pass (green) add clutter: draw them only when showAllWalk; stand dots are always drawn. */
export function visibleGroups(groups, showAllWalk) {
  return (groups || []).filter((g) => showAllWalk || g.key.startsWith("s:") || cellSummary(g).color !== "green");
}
