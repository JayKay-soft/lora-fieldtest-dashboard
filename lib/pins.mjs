export function buildPin({ summary, fix, note, name, by, nowMs, stale = false, avgN, standId }) {
  const acc = fix && fix.acc != null ? fix.acc : null;
  const pin = {
    id: `${by}-${nowMs}`,
    t: nowMs,
    lat: fix ? fix.lat : null,
    lon: fix ? fix.lon : null,
    acc,
    lowAcc: acc != null && acc > 30,
    ready: !!(summary && summary.ready),
    note: note || "",
    name: cleanName(name),
    by,
    sf: summary ? summary.sf : null,
    stale: !!stale,
  };
  if (typeof avgN === "number") pin.avgN = avgN;
  if (standId != null) pin.standId = standId; // links the LoRa results measured while standing here
  return pin;
}

export function mergePins(current, incoming) {
  const m = new Map();
  for (const p of [...(current || []), ...(incoming || [])]) if (p && p.id && !m.has(p.id)) m.set(p.id, p);
  return [...m.values()].sort((a, b) => a.t - b.t);
}

export function pinsMessage(pins) {
  return { v: 1, pins };
}

const NAME_MAX = 40;
const AUTO_RE = /^จุด (\d+)$/;
const byTime = (a, b) => a.t - b.t;

/** Trim, collapse whitespace, cut to 40 chars; "" for null/blank. */
export function cleanName(s) {
  if (s == null) return "";
  return String(s).replace(/\s+/g, " ").trim().slice(0, NAME_MAX);
}

/** name -> note -> "ไม่มีชื่อ" */
export function pinDisplayName(pin) {
  const n = cleanName(pin && pin.name);
  if (n) return n;
  const note = cleanName(pin && pin.note);
  return note || "ไม่มีชื่อ";
}

/** "จุด " + (highest existing auto number) + 1 */
export function nextAutoName(pins) {
  let max = 0;
  for (const p of pins || []) {
    const m = AUTO_RE.exec(cleanName(p && p.name));
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `จุด ${max + 1}`;
}

/** The broker's list is the truth: validated, sorted copy (no merge with local state). */
export function replacePins(incoming) {
  return (Array.isArray(incoming) ? incoming : [])
    .filter((p) => p && typeof p.id === "string" && typeof p.t === "number")
    .sort(byTime);
}

export function addPin(pins, pin) {
  return [...(pins || []), pin].sort(byTime);
}

export function removePin(pins, id) {
  return (pins || []).filter((p) => p.id !== id);
}

/** New list with the pin renamed, or null if the name is blank or the id is unknown. */
export function renamePin(pins, id, name) {
  const n = cleanName(name);
  if (!n || !(pins || []).some((p) => p.id === id)) return null;
  return pins.map((p) => (p.id === id ? { ...p, name: n } : p));
}

/** New list with the pin at (lat, lon), marked manual; the first measured GPS position is kept in gps*. Null if id unknown or coords invalid. */
export function movePin(pins, id, lat, lon) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !(pins || []).some((p) => p.id === id)) return null;
  return pins.map((p) => {
    if (p.id !== id) return p;
    const gps = p.manual ? {} : { gpsLat: p.lat, gpsLon: p.lon, gpsAcc: p.acc };
    return { ...p, ...gps, lat, lon, manual: true };
  });
}

/** Accuracy fields that describe the pin's current position: blank for a manual move (GPS values stay in gps*). */
export function positionAcc(p) {
  return p && p.manual ? { acc: null, lowAcc: null } : { acc: p.acc, lowAcc: p.lowAcc };
}
