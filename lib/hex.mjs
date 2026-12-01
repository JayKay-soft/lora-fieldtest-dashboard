// Snap results to pointy-top hex cells (centre-to-centre sizeM) and summarise per cell; pure apart from the Map accumulator.
const M_PER_DEG_LAT = 110540;
const M_PER_DEG_LON = 111320;
export const REF_LAT = 14; // fixed for the Nava Nakorn site (~14.1°N): one grid everywhere, no seam at x.5°

function cubeRound(q, r) {
  const s = -q - r;
  let rq = Math.round(q), rr = Math.round(r), rs = Math.round(s);
  const dq = Math.abs(rq - q), dr = Math.abs(rr - r), ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return [rq + 0, rr + 0]; // +0 turns -0 into 0 for stable ids
}

/** Deterministic cell for a point: id "<refLat>:<q>:<r>" and the cell centre. */
export function hexCell(lat, lon, sizeM = 10, refLat = REF_LAT) {
  const kx = M_PER_DEG_LON * Math.cos(refLat * Math.PI / 180);
  const x = lon * kx, y = lat * M_PER_DEG_LAT;
  const R = sizeM / Math.sqrt(3); // circumradius
  const [q, r] = cubeRound((Math.sqrt(3) / 3 * x - y / 3) / R, (2 / 3 * y) / R);
  const cx = R * Math.sqrt(3) * (q + r / 2), cy = R * 1.5 * r;
  return { id: `${refLat}:${q}:${r}`, lat: cy / M_PER_DEG_LAT, lon: cx / kx };
}

/** Add one result to its cell (creates the cell). Returns the cell. */
export function addResult(cells, lat, lon, sf, ok, sizeM = 10) {
  const h = hexCell(lat, lon, sizeM);
  let c = cells.get(h.id);
  if (!c) { c = { id: h.id, lat: h.lat, lon: h.lon, sf: {} }; cells.set(h.id, c); }
  const s = c.sf[sf] || (c.sf[sf] = { ok: 0, total: 0 });
  s.total++; if (ok) s.ok++;
  return c;
}

/** k of n tried SFs pass (ok*2 >= total); green all, red none, orange some. */
export function cellSummary(cell) {
  const rows = Object.entries((cell && cell.sf) || {})
    .map(([sf, v]) => ({ sf: Number(sf), ok: v.ok, total: v.total, pass: v.total > 0 && v.ok * 2 >= v.total }))
    .sort((a, b) => a.sf - b.sf);
  const n = rows.length, k = rows.filter((r) => r.pass).length;
  return { k, n, color: n > 0 && k === n ? "green" : k === 0 ? "red" : "orange", rows };
}
