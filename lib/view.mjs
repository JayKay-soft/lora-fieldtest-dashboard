export const SF_LIST = [7, 8, 9, 10, 11, 12];
const nz = (v) => (v === undefined ? null : v);

export function sfRows(summary, nowMs) {
  const sf = (summary && summary.sf) || {};
  return SF_LIST.map((s) => {
    const r = sf[s] || sf[String(s)] || {};
    return {
      sf: s,
      n60: r.n60 ?? 0,
      upRssi: nz(r.up_rssi), upSnr: nz(r.up_snr),
      dnRssi: nz(r.dn_rssi), dnSnr: nz(r.dn_snr),
      margin: nz(r.margin), pass: nz(r.pass), pdr: nz(r.pdr),
    };
  });
}

export function staleSeconds(lastMsgMs, nowMs) {
  return lastMsgMs == null ? null : Math.max(0, Math.floor((nowMs - lastMsgMs) / 1000));
}

export function pinColor(pin) {
  const vals = Object.values((pin && pin.sf) || {});
  const passed = vals.filter((v) => v && v.pass === true).length;
  if (vals.length && passed === vals.length) return "green";
  if (passed === 0) return "red";
  return "orange";
}
