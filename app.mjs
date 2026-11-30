let cfg;
try { cfg = (await import("./config.js")).default; }
catch (e) {
  document.body.insertAdjacentHTML("afterbegin", '<p style="padding:16px;color:#d23a2f;font-weight:600">โหลด config.js ไม่สำเร็จ — สร้างจาก config.example.js แล้วใส่รหัสผ่านผู้ดู</p>');
  throw e;
}
import { pairGps, effectiveTime } from "./lib/gps.mjs";
import { buildPin, mergePins, pinsMessage } from "./lib/pins.mjs";
import { sfRows, staleSeconds, pinColor } from "./lib/view.mjs";

const P = cfg.prefix;
const $ = (id) => document.getElementById(id);
const fmt = (v, d = 1) => (v == null ? "–" : Number(v).toFixed(d));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const state = { summary: null, summaryBoard: null, lastMsgMs: null, pins: [], fixes: [], myFix: null, reporter: false, client: null, reporterUser: null, pinsLoaded: false, pinsDenied: false, pinsTimeout: false };

// ---------- map ----------
const map = L.map("map", { tapHold: true, preferCanvas: true }).setView([14.0, 100.7], 6);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap" }).addTo(map);
const pinLayer = L.layerGroup().addTo(map);
const trackLayer = L.layerGroup().addTo(map);
const trackMarkers = [];
const TRACK_MAX = 2000;
let me = null, beacon = null, firstFix = true;
const trackLine = L.polyline([], { color: "#1f5fd6", weight: 3 }).addTo(map);

function setBeacon(ll, save) {
  if (beacon) beacon.setLatLng(ll);
  else beacon = L.marker(ll, { title: "beacon" }).addTo(map).bindTooltip("beacon");
  if (save) store.set("beacon", JSON.stringify(ll));
}
try { const b = JSON.parse(store.get("beacon") || "null"); if (b) { setBeacon(b, false); map.setView(b, 16); } } catch { /* ignore */ }

// long-press (touch) / right-click (desktop) places the beacon; Leaflet synthesises contextmenu on long-press
map.on("contextmenu", (e) => setBeacon(e.latlng, true));

function drawPins() {
  pinLayer.clearLayers();
  for (const p of state.pins) {
    if (p.lat == null) continue;
    const col = pinColor(p);
    const rows = Object.entries(p.sf || {}).map(([k, v]) => `SF${esc(k)}: ${v && v.pass ? "ผ่าน" : "ไม่ผ่าน"} (margin ${fmt(v && v.margin)})`).join("<br>");
    L.circleMarker([p.lat, p.lon], { radius: 10, color: p.lowAcc ? "#555" : col, weight: p.lowAcc ? 4 : 2, dashArray: p.lowAcc ? "3 3" : null, fillColor: col, fillOpacity: 0.85 })
      .bindPopup(`${new Date(p.t).toLocaleTimeString("th-TH")} · ${esc(p.by)}<br>${p.ready ? "พร้อม" : "ยังไม่พร้อม"}${p.lowAcc ? " · GPS ไม่แม่น" : ""}<br>${esc(p.note)}<br>${rows}`)
      .addTo(pinLayer);
  }
}

// ---------- table ----------
function renderTable() {
  const rows = sfRows(state.summary, Date.now());
  $("sfbody").innerHTML = rows.map((r) => {
    const cls = r.pass == null ? "" : r.pass ? "pass" : "fail";
    return `<tr><td>SF${r.sf}</td><td>${esc(r.n60)}</td><td>${fmt(r.upRssi)}/${fmt(r.upSnr)}</td><td>${fmt(r.dnRssi)}/${fmt(r.dnSnr)}</td><td>${fmt(r.margin)}</td><td class="${cls}">${r.pass == null ? "–" : r.pass ? "ผ่าน" : "ไม่ผ่าน"}</td><td>${r.pdr == null ? "–" : esc(r.pdr) + "%"}</td></tr>`;
  }).join("");
  const s = state.summary;
  $("extra").textContent = s ? `แบต: ${s.batt == null ? "–" : s.batt + " mV"} · WiFi: ${s.wifi == null ? "–" : s.wifi + " dBm"}` : "";
  const ready = !!(s && s.ready);
  $("ready").textContent = ready ? "พร้อมปัก" : "ยังไม่พร้อม";
  $("ready").className = "chip" + (ready ? " on" : "");
  $("board").textContent = "บอร์ด: " + (state.summaryBoard || "–");
}
function renderStale() {
  const s = staleSeconds(state.lastMsgMs, Date.now());
  $("stale").textContent = s == null ? "ข้อมูลล่าสุด: –" : `ข้อมูลล่าสุด: ${s} วินาทีก่อน`;
  $("stale").className = "chip" + (s != null && s > 15 ? " off" : "");
}
setInterval(renderStale, 1000);

// ---------- MQTT ----------
function setConn(ok, text) { $("conn").textContent = text; $("conn").className = "chip " + (ok ? "on" : "off"); }

function onGps(msg, arrivalMs) {
  const t = effectiveTime(msg, arrivalMs);
  state.fixes.push({ t, lat: msg.lat, lon: msg.lon, acc: msg.acc });
  if (state.fixes.length > 600) state.fixes.shift();
  trackLine.addLatLng([msg.lat, msg.lon]);
  if (!me) me = L.circleMarker([msg.lat, msg.lon], { radius: 8, color: "#fff", weight: 2, fillColor: "#1f5fd6", fillOpacity: 1 }).addTo(map);
  me.setLatLng([msg.lat, msg.lon]);
  if (firstFix) { map.setView([msg.lat, msg.lon], 17); firstFix = false; }
}
function onResult(msg, arrivalMs) {
  const fix = pairGps(state.fixes, effectiveTime(msg, arrivalMs));
  if (!fix) return;
  const col = msg.res === "ok" ? "#1a9b46" : "#d23a2f";
  const mk = L.circleMarker([fix.lat, fix.lon], { radius: 4, color: col, fillColor: col, fillOpacity: 0.8, weight: 1 }).bindTooltip(`SF${esc(msg.sf)} ${esc(msg.res)}`).addTo(trackLayer);
  trackMarkers.push(mk);
  while (trackMarkers.length > TRACK_MAX) trackLayer.removeLayer(trackMarkers.shift());
}
function handle(topic, buf) {
  const now = Date.now();
  let msg; try { msg = JSON.parse(buf.toString()); } catch { return; }
  const rest = topic.startsWith(P + "/") ? topic.slice(P.length + 1) : topic;
  const [kind, board] = rest.split("/");
  if (kind === "summary") {
    state.lastMsgMs = now;
    if (!state.summaryBoard || (board || "").startsWith("w") || board === state.summaryBoard) { state.summary = msg; state.summaryBoard = board; }
    renderTable();
  } else if (kind === "result") { state.lastMsgMs = now; onResult(msg, now); }
  else if (kind === "gps") { if (!(state.reporter && msg.by === (state.reporterUser && state.reporterUser.user))) onGps(msg, now); }
  else if (kind === "pins") { state.pins = mergePins(state.pins, msg.pins); state.pinsLoaded = true; drawPins(); updatePinBtn(); }
  // status/<board> retained online/offline: not displayed yet
}

function updatePinBtn() {
  const b = $("pinBtn");
  if (state.pinsDenied) { b.disabled = true; b.textContent = "ปักหมุดไม่ได้ (ไม่มีสิทธิ์อ่านหมุด)"; }
  else if (!state.pinsLoaded && !state.pinsTimeout) { b.disabled = true; b.textContent = "กำลังโหลดหมุด…"; }
  else { b.disabled = false; b.textContent = "ปักหมุด"; }
}
let pinsTimer = null;

function connect() {
  if (state.client) { state.client.end(true); state.client = null; }
  const rep = state.reporter;
  const user = rep ? state.reporterUser.user : cfg.viewerUser;
  const pass = rep ? state.reporterUser.pass : cfg.viewerPass;
  setConn(false, "กำลังเชื่อมต่อ…");
  const c = mqtt.connect(cfg.wss, { username: user, password: pass, clientId: "dash-" + Math.random().toString(16).slice(2, 10), reconnectPeriod: 3000, connectTimeout: 10000, clean: true });
  state.client = c;
  let authFailed = false;
  const gateReset = () => { clearTimeout(pinsTimer); state.pinsLoaded = false; state.pinsDenied = false; state.pinsTimeout = false; updatePinBtn(); };
  gateReset();
  c.on("connect", () => {
    if (c !== state.client) return;
    gateReset(); // every (re)connection: wait for the retained pins again, fallback timer starts only once connected
    pinsTimer = setTimeout(() => { state.pinsTimeout = true; updatePinBtn(); }, 5000);
    setConn(true, "เชื่อมต่อแล้ว");
    c.subscribe([`${P}/result/+`, `${P}/summary/+`, `${P}/status/+`, `${P}/gps`, `${P}/pins`], { qos: 0 }, (err, granted) => {
      if (err) $("msg").textContent = "subscribe ไม่สำเร็จ: " + err.message;
      else if (granted && granted.some((g) => g.qos === 128)) {
        $("msg").textContent = "ไม่มีสิทธิ์ subscribe บางหัวข้อ";
        if (granted.some((g) => g.qos === 128 && g.topic === `${P}/pins`)) { state.pinsDenied = true; updatePinBtn(); }
      }
    });
  });
  c.on("reconnect", () => { if (c !== state.client) return; if (!authFailed) setConn(false, "กำลังเชื่อมต่อใหม่…"); });
  c.on("close", () => { if (c !== state.client) return; clearTimeout(pinsTimer); if (!authFailed) { setConn(false, "หลุดการเชื่อมต่อ"); gateReset(); } });
  c.on("offline", () => { if (c !== state.client) return; if (!authFailed) setConn(false, "ออฟไลน์"); });
  c.on("error", (e) => {
    if (c !== state.client) return;
    const m = e && e.message ? e.message : String(e);
    if ([4, 5, 134, 135].includes(e && e.code) || /not authori[sz]ed|bad user/i.test(m)) {
      authFailed = true;
      if (state.reporter) store.set("repOn", ""); // don't auto-resume reporter mode with bad credentials
      c.end(true); // stop retrying with bad credentials
      setConn(false, "รหัสผ่านไม่ถูกต้อง");
      $("msg").textContent = "เข้าสู่ระบบไม่สำเร็จ (ชื่อผู้ใช้/รหัสผ่านผิดหรือไม่มีสิทธิ์) — ตรวจสอบแล้วลองใหม่";
      return;
    }
    setConn(false, "ผิดพลาด"); $("msg").textContent = "MQTT: " + m;
  });
  c.on("message", (topic, buf) => { if (c !== state.client) return; handle(topic, buf); });
}

// ---------- reporter mode ----------
let watchId = null, wakeLock = null, lastPub = 0;

async function acquireWake() {
  if (!("wakeLock" in navigator)) { $("wakeInfo").textContent = "เครื่องนี้ไม่รองรับกันจอดับ — ตั้งจอให้ไม่ดับเอง"; return; }
  try {
    wakeLock = await navigator.wakeLock.request("screen");
    $("wakeInfo").textContent = "กันจอดับ: เปิด";
    wakeLock.addEventListener("release", () => { wakeLock = null; });
  } catch (e) {
    $("wakeInfo").textContent = "กันจอดับไม่สำเร็จ: " + (e.name || e) + " — แตะหน้าจอหนึ่งครั้ง";
    // some browsers need a user gesture (e.g. right after a reload): retry on the next tap
    document.addEventListener("pointerdown", () => { if (state.reporter && !wakeLock) acquireWake(); }, { once: true });
  }
}
document.addEventListener("visibilitychange", () => { if (state.reporter && document.visibilityState === "visible" && !wakeLock) acquireWake(); });

function startGps() {
  if (!("geolocation" in navigator)) { $("gpsInfo").textContent = "เครื่องนี้ไม่รองรับ GPS"; return; }
  watchId = navigator.geolocation.watchPosition((pos) => {
    const c = pos.coords, now = Date.now();
    state.myFix = { t: now, lat: c.latitude, lon: c.longitude, acc: c.accuracy };
    $("gpsInfo").textContent = `GPS: ±${Math.round(c.accuracy)} m${c.accuracy > 30 ? " (ไม่แม่น)" : ""}`;
    onGps({ t: now, lat: c.latitude, lon: c.longitude, acc: c.accuracy }, now);
    if (now - lastPub >= 1500 && state.client && state.client.connected) {
      lastPub = now;
      state.client.publish(`${P}/gps`, JSON.stringify({ t: now, lat: c.latitude, lon: c.longitude, acc: c.accuracy, by: state.reporterUser.user }), { qos: 0 });
    }
  }, (err) => { $("gpsInfo").textContent = "GPS ผิดพลาด: " + err.message; }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
function stopReporter() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
  state.reporter = false; state.reporterUser = null;
  store.set("repOn", "");
  $("repBox").style.display = "none"; $("credBox").style.display = ""; $("rep").classList.remove("show");
  $("modeBtn").textContent = "โหมดผู้รายงาน: ปิด";
  connect();
}
function startReporter(user, pass) {
  state.reporter = true; state.reporterUser = { user, pass };
  store.set("repOn", "1"); // resume reporter mode after a reload
  $("credBox").style.display = "none"; $("repBox").style.display = "";
  $("modeBtn").textContent = "โหมดผู้รายงาน: เปิด (กดเพื่อปิด)";
  connect(); startGps(); acquireWake();
}
$("modeBtn").onclick = () => {
  if (state.reporter) return stopReporter();
  $("rep").classList.toggle("show");
  $("ruser").value = store.get("repUser") || ""; $("rpass").value = store.get("repPass") || "";
};
$("credBtn").onclick = () => {
  const u = $("ruser").value.trim(), p = $("rpass").value;
  if (!u || !p) { $("msg").textContent = "กรอกชื่อผู้ใช้และรหัสผ่าน"; return; }
  store.set("repUser", u); store.set("repPass", p);
  startReporter(u, p);
};

$("pinBtn").onclick = () => {
  const c = state.client;
  if (!c || !c.connected) { $("msg").textContent = "ยังไม่เชื่อมต่อ ปักหมุดไม่ได้"; return; }
  if (state.pinsDenied) return;
  if (!state.pinsLoaded && !confirm("ยังไม่พบหมุดเดิมบน broker — ถ้าปักตอนนี้จะเขียนทับหมุดเดิม (ถ้ามี) ยืนยันว่าไม่มีหมุดเดิม?")) return;
  const stale = !state.summary || (staleSeconds(state.lastMsgMs, Date.now()) ?? Infinity) > 15;
  if (stale && !confirm("ข้อมูลล่าสุดเก่าเกิน 15 วินาที (หรือยังไม่มีข้อมูล) — ยืนยันปักหมุดด้วยข้อมูลนี้?")) return;
  const fix = state.myFix && Date.now() - state.myFix.t < 10000 ? state.myFix : null;
  const pin = buildPin({ summary: state.summary, fix, note: $("note").value, by: state.reporterUser.user, nowMs: Date.now(), stale });
  state.pins = mergePins(state.pins, [pin]); // state.pins already holds the latest retained set
  c.publish(`${P}/pins`, JSON.stringify(pinsMessage(state.pins)), { qos: 1, retain: true }, (err) => {
    $("msg").textContent = err ? "ปักหมุดไม่สำเร็จ: " + err.message : `ปักหมุดแล้ว (${state.pins.length} จุด)${fix ? "" : " — ไม่มีพิกัด GPS"}${pin.ready ? "" : " — ยังไม่พร้อม"}`;
  });
  $("note").value = ""; drawPins();
};

// ---------- export ----------
function download(name, mime, text) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type: mime })); a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
}
const SFS = [7, 8, 9, 10, 11, 12];
$("csvBtn").onclick = () => {
  const q = (v) => { let t = String(v ?? ""); if (typeof v === "string" && /^[=+\-@]/.test(t)) t = "'" + t; return `"${t.replace(/"/g, '""')}"`; };
  const head = ["id", "time", "lat", "lon", "acc", "lowAcc", "ready", "by", "note", "color", ...SFS.flatMap((s) => [`sf${s}_pass`, `sf${s}_margin`])];
  const lines = state.pins.map((p) => [p.id, new Date(p.t).toISOString(), p.lat, p.lon, p.acc, p.lowAcc, p.ready, p.by, p.note, pinColor(p),
    ...SFS.flatMap((s) => { const v = (p.sf || {})[s] || {}; return [v.pass, v.margin]; })].map(q).join(","));
  download("pins.csv", "text/csv", "﻿" + [head.map(q).join(","), ...lines].join("\n"));
};
$("geoBtn").onclick = () => {
  const gj = { type: "FeatureCollection", features: state.pins.filter((p) => p.lat != null).map((p) => ({
    type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { ...p, color: pinColor(p) } })) };
  download("pins.geojson", "application/geo+json", JSON.stringify(gj, null, 2));
};

// Local-only demo (no network publish): open with ?demo to fill the table.
if (location.search.includes("demo")) {
  const sf = {}; for (const s of SFS) sf[s] = { n60: 4, up_rssi: -100 - s * 2, up_snr: 5 - s, dn_rssi: null, dn_snr: null, margin: s < 11 ? 12.5 : 6, pass: s < 11, pdr: 95 };
  state.summary = { ready: true, batt: null, wifi: null, sf }; state.summaryBoard = "w-demo"; state.lastMsgMs = Date.now(); renderTable();
}

renderTable(); renderStale(); updatePinBtn();
{
  const u = store.get("repUser"), p = store.get("repPass");
  if (store.get("repOn") === "1" && u && p) { $("rep").classList.add("show"); startReporter(u, p); }
  else connect();
}
