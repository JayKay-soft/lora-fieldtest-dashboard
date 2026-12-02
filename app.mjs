let cfg;
try { cfg = (await import("./config.js")).default; }
catch (e) {
  document.body.insertAdjacentHTML("afterbegin", '<p style="padding:16px;color:#d23a2f;font-weight:600">โหลด config.js ไม่สำเร็จ — สร้างจาก config.example.js แล้วใส่รหัสผ่านผู้ดู</p>');
  throw e;
}
import { pairGps, effectiveTime, usableFix, shouldExtendTrack, bestFix, MAX_ACC_M, updateStillAvg, nextShownFix, standOf, distanceM } from "./lib/gps.mjs?v=1202-1222";
import { createTracker, trackerStep, trackerTick, trackerFix, trackerStand, trackerWalk } from "./lib/stand.mjs?v=1202-1222";
import { createHeading, headingFeed, headingFromOrientation } from "./lib/pdr.mjs?v=1202-1222";
import { createStepDetector, stepFeed } from "./lib/motion.mjs?v=1202-1222";
import { buildPin, pinsMessage, replacePins, addPin, removePin, renamePin, movePin, positionAcc, nextAutoName, pinDisplayName } from "./lib/pins.mjs?v=1202-1222";
import { cellSummary } from "./lib/hex.mjs?v=1202-1222";
import { groupResults, visibleGroups } from "./lib/results.mjs?v=1202-1222";
import { sfRows, staleSeconds, pinColor } from "./lib/view.mjs?v=1202-1222";

const P = cfg.prefix;
const $ = (id) => document.getElementById(id);
const fmt = (v, d = 1) => (v == null ? "–" : Number(v).toFixed(d));
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } },
};

const state = { results: [], stands: new Map(), summary: null, summaryBoard: null, lastMsgMs: null, pins: [], fixes: [], myFix: null, reporter: false, client: null, reporterUser: null, pinsLoaded: false, pinsDenied: false, pinsTimeout: false };

// ---------- map ----------
const map = L.map("map", { tapHold: true, preferCanvas: true }).setView([14.0, 100.7], 6);
L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: "&copy; OpenStreetMap" }).addTo(map);
// one shared canvas (a second canvas pane would swallow taps on result dots); pins are kept drawn last instead
const pinLayer = L.layerGroup().addTo(map);
const trackLayer = L.layerGroup().addTo(map);
// results: one dot per stand (standing-still spot, or the pin made there), else per 10 m hex cell while walking
const groupMarkers = new Map(); // group key -> Leaflet marker
let groupsByPin = new Map();    // pin id -> its stand's result group (shown in the pin popup)
let me = null, meCircle = null, meShown = null, meAvg = null, beacon = null, firstFix = true, lastTrackPt = null;
const myFixes = []; // this phone's own GPS fixes (fallback for the pin position)
let tr = createTracker(); // reporter: standing-still spot (steps end it at once, GPS rule as fallback)
let moveId = null;   // pin waiting for a map tap in move mode
// faint walk line, added before any result dot so it always draws underneath them; on/off remembered per phone
const trackLine = L.polyline([], { color: "#1f5fd6", weight: 2, opacity: 0.4, interactive: false });
let trackOn = store.get("trackOn") !== "0";
function applyTrack() {
  if (trackOn) { if (!map.hasLayer(trackLine)) { trackLine.addTo(map); trackLine.bringToBack(); } }
  else map.removeLayer(trackLine);
  $("trackBtn").textContent = "เส้นทางเดิน: " + (trackOn ? "เปิด" : "ปิด");
}
$("trackBtn").onclick = () => { trackOn = !trackOn; store.set("trackOn", trackOn ? "1" : "0"); applyTrack(); };
applyTrack();
// walking cells that all pass are hidden by default (clutter); orange/red and standing spots are always shown
let walkAll = store.get("walkAll") === "1";
if (!$("walkBtn")) { // a phone may still have the old index.html cached (Pages max-age): add the button here
  const b = document.createElement("button"); b.id = "walkBtn"; $("trackBtn").after(b);
}
function applyWalk() { $("walkBtn").textContent = "ผลระหว่างเดิน: " + (walkAll ? "ทั้งหมด" : "เฉพาะไม่ผ่าน"); }
$("walkBtn").onclick = () => { walkAll = !walkAll; store.set("walkAll", walkAll ? "1" : "0"); applyWalk(); renderResults(); };
applyWalk();

function setBeacon(ll, save) {
  if (beacon) beacon.setLatLng(ll);
  else beacon = L.marker(ll, { title: "beacon" }).addTo(map).bindTooltip("beacon");
  if (save) store.set("beacon", JSON.stringify(ll));
}
try { const b = JSON.parse(store.get("beacon") || "null"); if (b) { setBeacon(b, false); map.setView(b, 16); } } catch { /* ignore */ }

// long-press (touch) / right-click (desktop) places the beacon; Leaflet synthesises contextmenu on long-press
map.on("contextmenu", (e) => setBeacon(e.latlng, true));

const PIN_COLORS = { green: "#1a9b46", orange: "#e08a00", red: "#d23a2f" };
const pinMarkers = new Map(); // pin id -> Leaflet marker (for list-row tap)
let lastAutoName = "";

function drawPins() {
  pinLayer.clearLayers();
  pinMarkers.clear();
  for (const p of state.pins) {
    if (p.lat == null) continue;
    const col = pinColor(p);
    const name = esc(pinDisplayName(p));
    const rows = Object.entries(p.sf || {}).map(([k, v]) => `SF${esc(k)}: ${v && v.pass ? "ผ่าน" : "ไม่ผ่าน"} (margin ${fmt(v && v.margin)})`).join("<br>");
    const note = p.note && p.note !== p.name ? `<br>${esc(p.note)}` : "";
    const low = p.lowAcc && !p.manual; // a manual position is trusted: solid outline
    const where = p.manual ? ` · แก้ด้วยมือ (GPS เดิม ${p.gpsAcc == null ? "ไม่มีพิกัด" : "±" + Math.round(p.gpsAcc) + " m"})` : p.lowAcc ? " · GPS ไม่แม่น" : "";
    const avg = !p.manual && typeof p.avgN === "number" ? ` · เฉลี่ยจาก ${esc(p.avgN)} ค่า` : "";
    const head = `<b>${name}</b><br>${new Date(p.t).toLocaleTimeString("th-TH")} · ${esc(p.by)}<br>${p.ready ? "พร้อม" : "ยังไม่พร้อม"}${where}${avg}${note}<br>${rows}`;
    const mk = L.circleMarker([p.lat, p.lon], { radius: 10, color: low ? "#555" : col, weight: low ? 4 : 2, dashArray: low ? "3 3" : null, fillColor: col, fillOpacity: 0.85 })
      .bindPopup(() => head + standResultsHtml(p.id)) // built on open: includes results that arrived after the pin
      .bindTooltip(name, { permanent: true, direction: "right", offset: [10, 0], className: "pinlabel" })
      .addTo(pinLayer);
    pinMarkers.set(p.id, mk);
  }
  renderPinList();
  renderResults(); // a moved pin takes its stand's results along
}

function standResultsHtml(pinId) {
  const g = groupsByPin.get(pinId);
  if (!g) return "";
  const s = cellSummary(g);
  return `<br><b>ผล LoRa ที่จุดนี้: ${s.k}/${s.n} SF ผ่าน</b><br>` + s.rows.map((r) => `SF${esc(r.sf)} ok ${r.ok}/${r.total}`).join("<br>");
}

function sfPassText(p) {
  const v = Object.values(p.sf || {});
  if (!v.length) return "ไม่มีข้อมูล SF";
  const k = v.filter((x) => x && x.pass).length;
  return k === v.length ? "ผ่านทุก SF" : k === 0 ? "ไม่ผ่าน" : `ผ่าน ${k}/${v.length} SF`;
}

function renderPinList() {
  const list = [...state.pins].reverse(); // newest first
  $("pinCount").textContent = `หมุดที่ปักแล้ว (${list.length})`;
  const ul = $("pinList");
  if (!list.length) { ul.innerHTML = '<li class="empty">ยังไม่มีหมุด</li>'; }
  else {
    ul.innerHTML = list.map((p) => {
      const time = new Date(p.t).toLocaleTimeString("th-TH", { hour: "2-digit", minute: "2-digit" });
      const acc = p.manual ? "แก้ด้วยมือ" : p.acc == null ? "ไม่มีพิกัด" : `±${Math.round(p.acc)} m${p.lowAcc ? " (ไม่แม่น)" : ""}`;
      const acts = state.reporter ? `<span class="acts"><button data-act="rename">แก้ชื่อ</button><button data-act="move">ย้าย</button><button data-act="del">ลบ</button></span>` : "";
      return `<li data-id="${esc(p.id)}"><span class="dot" style="background:${PIN_COLORS[pinColor(p)] || "#888"}"></span>` +
        `<span class="info"><b>${esc(pinDisplayName(p))}</b>${time} · ${sfPassText(p)} · ${acc}</span>${acts}</li>`;
    }).join("");
  }
  // prefill the name field with the next auto name unless the user typed their own
  const next = nextAutoName(state.pins);
  const f = $("note");
  if (!f.value || f.value === lastAutoName) f.value = next;
  lastAutoName = next;
}

$("pinList").addEventListener("click", (e) => {
  const li = e.target.closest("li[data-id]");
  if (!li) return;
  const id = li.dataset.id;
  const act = e.target.closest("button") && e.target.closest("button").dataset.act;
  if (act === "del") return deletePin(id);
  if (act === "rename") return renamePinUi(id);
  if (act === "move") return movePinUi(id);
  const mk = pinMarkers.get(id);
  if (mk) {
    $("map").scrollIntoView({ behavior: "smooth", block: "start" }); // list sits below the map on phones
    map.setView(mk.getLatLng(), Math.max(map.getZoom(), 16)); mk.openPopup();
  }
  else $("msg").textContent = "หมุดนี้ไม่มีพิกัด GPS";
});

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
  // walking with step + compass dead reckoning: the reporter sends plat/plon/pacc, used instead of raw GPS
  const pdr = Number.isFinite(msg.plat) && Number.isFinite(msg.plon) && Number.isFinite(msg.pacc);
  const f = pdr ? { t, lat: msg.plat, lon: msg.plon, acc: msg.pacc } : { t, lat: msg.lat, lon: msg.lon, acc: msg.acc };
  // the reporter phone sends its stand (sv=2: sid/slat/slon/sacc/sn, sm = merged ids; no sid while walking)
  // so every screen agrees; compute here only for old senders without it
  let st = null;
  if (msg.sv != null) {
    if (msg.sid != null && Number.isFinite(msg.slat) && Number.isFinite(msg.slon)) {
      st = { id: msg.sid, lat: msg.slat, lon: msg.slon, acc: msg.sacc, n: msg.sn };
      for (const id of Array.isArray(msg.sm) ? msg.sm : []) state.stands.set(id, { mergedInto: msg.sid }); // walked in a circle: same spot
    }
  } else { meAvg = updateStillAvg(meAvg, f); st = standOf(meAvg); }
  f.sid = usableFix(f) && st ? st.id : null; // results paired with this fix belong to this stand
  if (st) state.stands.set(st.id, st);
  state.fixes.push(f);
  if (state.fixes.length > 600) state.fixes.shift();
  // indoor drift: draw the track only from accurate fixes, and only when the move exceeds the fix's accuracy
  if (usableFix(f) && shouldExtendTrack(lastTrackPt, f)) { trackLine.addLatLng([f.lat, f.lon]); lastTrackPt = f; }
  // Google-Maps style: dot = the stand centre, circle = its collective accuracy; moves only after a real walk
  const shown = nextShownFix(meShown, st, f);
  if (shown && shown !== meShown) {
    meShown = shown;
    if (!me) {
      meCircle = L.circle([shown.lat, shown.lon], { radius: shown.acc, color: "#1f5fd6", weight: 1, opacity: 0.5, fillColor: "#1f5fd6", fillOpacity: 0.12, interactive: false }).addTo(map);
      me = L.circleMarker([shown.lat, shown.lon], { radius: 8, color: "#fff", weight: 2, fillColor: "#1f5fd6", fillOpacity: 1, interactive: false }).addTo(map);
    }
    me.setLatLng([shown.lat, shown.lon]); meCircle.setLatLng([shown.lat, shown.lon]).setRadius(shown.acc);
  }
  if (firstFix) { map.setView([msg.lat, msg.lon], 17); firstFix = false; }
  if (st && state.results.length) renderResults(); // the stand centre may have settled
}
function onResult(msg, arrivalMs) {
  const fix = pairGps(state.fixes.filter((f) => usableFix(f)), effectiveTime(msg, arrivalMs)); // skip fixes worse than 30 m
  if (!fix || msg.sf == null) return;
  state.results.push({ t: fix.t, sf: msg.sf, ok: msg.res === "ok", sid: fix.sid, lat: fix.lat, lon: fix.lon });
  if (state.results.length > 5000) state.results.shift();
  renderResults();
}
function renderResults() {
  const groups = groupResults(state.results, state.stands, state.pins);
  groupsByPin = new Map();
  for (const g of groups) if (g.pinId) groupsByPin.set(g.pinId, g);
  const seen = new Set();
  let added = false;
  for (const g of visibleGroups(groups, walkAll)) {
    seen.add(g.key);
    const s = cellSummary(g);
    const col = PIN_COLORS[s.color];
    const html = `<b>${s.k}/${s.n} SF ผ่าน</b>${g.key.startsWith("s:") ? " · จุดที่ยืน" : ""}<br>` + s.rows.map((r) => `SF${esc(r.sf)} ok ${r.ok}/${r.total}`).join("<br>");
    let mk = groupMarkers.get(g.key);
    if (!mk) {
      mk = L.circleMarker([g.lat, g.lon], { radius: 6, weight: 1 }).bindPopup(html).addTo(trackLayer);
      groupMarkers.set(g.key, mk); added = true;
    } else {
      mk.setPopupContent(html);
      const ll = mk.getLatLng(); // stay put while the stand centre settles by less than 2 m; a pin position is exact
      if (g.pinId || distanceM({ lat: ll.lat, lon: ll.lng }, g) >= 2) mk.setLatLng([g.lat, g.lon]);
    }
    mk.setStyle({ color: col, fillColor: col, fillOpacity: 0.8 });
  }
  for (const [k, mk] of groupMarkers) if (!seen.has(k)) { trackLayer.removeLayer(mk); groupMarkers.delete(k); }
  if (added) pinLayer.eachLayer((l) => l.bringToFront()); // a new dot is drawn last: lift the pins back above it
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
  else if (kind === "pins") { state.pins = replacePins(msg.pins); state.pinsLoaded = true; drawPins(); updatePinBtn(); } // broker list is the truth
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
    myFixes.push(state.myFix); if (myFixes.length > 60) myFixes.shift();
    tr = trackerFix(trackerTick(tr, now), state.myFix);
    renderGpsInfo();
    const st = trackerStand(tr); // shared with every screen so they all put results at the same spot
    const w = trackerWalk(tr); // walking: dead-reckoned position, shared so every screen draws the same path
    const sm = { sv: 2, ...(st ? { sid: st.id, slat: st.lat, slon: st.lon, sacc: st.acc, sn: st.n, sm: st.merged } : {}), ...(w ? { plat: w.lat, plon: w.lon, pacc: w.acc } : {}) };
    onGps({ t: now, lat: c.latitude, lon: c.longitude, acc: c.accuracy, ...sm }, now);
    if (now - lastPub >= 1500 && state.client && state.client.connected) {
      lastPub = now;
      state.client.publish(`${P}/gps`, JSON.stringify({ t: now, lat: c.latitude, lon: c.longitude, acc: c.accuracy, ...sm, by: state.reporterUser.user }), { qos: 0 });
    }
  }, (err) => { $("gpsInfo").textContent = "GPS ผิดพลาด: " + err.message; }, { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 });
}
function renderGpsInfo() {
  const f = state.myFix, a = standFix(Date.now());
  const gps = f ? `GPS: ±${Math.round(f.acc)} m${f.acc > 30 ? " (ไม่แม่น)" : ""}` : "GPS: –";
  const w = trackerWalk(tr);
  const where = tr.moving ? (w ? ` · กำลังเดิน ±${w.acc.toFixed(1)} ม. (ก้าว+เข็มทิศ)` : " · กำลังเดิน (ใช้ GPS)") : a ? ` · ยืนนิ่ง ${a.n} ค่า รวม ±${a.acc.toFixed(1)} ม. (ประมาณ)` : "";
  const sensor = motionOk ? ` · ก้าว ${stepCount}` : ` · ${motionMsg}`;
  const h = headingNow();
  const compass = h != null ? ` · ทิศ ${Math.round(h)}°` : ` · ${compassMsg}`;
  $("gpsInfo").textContent = gps + where + sensor + compass;
}
/** The current stand when fresh (last fix within 15 s), else null. */
function standFix(nowMs) {
  const st = trackerStand(tr);
  return st && tr.avg && nowMs - tr.avg.t <= 15000 ? st : null;
}

// ---------- steps from the accelerometer (reporter phone only) ----------
let stepDet = createStepDetector(), motionOn = false, motionOk = false, stepCount = 0, motionMsg = "เซนเซอร์ก้าว: รอ…";
function onMotion(e) {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null) return;
  motionOk = true;
  const now = Date.now();
  const r = stepFeed(stepDet, now, a.x, a.y, a.z);
  stepDet = r.d;
  if (r.step) { stepCount++; tr = trackerStep(tr, now, headingNow()); }
}

// ---------- compass (reporter phone only) ----------
// iOS: webkitCompassHeading; Android: 'deviceorientationabsolute' alpha/beta/gamma. Assumes the phone points the way you walk.
let heading = createHeading(), compassAt = 0, compassOn = false, compassMsg = "เข็มทิศ: รอ…";
function onOrient(e) {
  let h = null;
  if (Number.isFinite(e.webkitCompassHeading)) h = e.webkitCompassHeading;
  else if (e.absolute || e.type === "deviceorientationabsolute") h = headingFromOrientation(e.alpha, e.beta, e.gamma, (screen.orientation && screen.orientation.angle) || 0);
  if (h == null) return;
  heading = headingFeed(heading, h); compassAt = Date.now();
}
/** Smoothed compass heading, or null when no reading in the last 2 s. */
function headingNow() { return Date.now() - compassAt < 2000 ? heading.deg : null; }
// heading triangle on the edge of the you-are-here dot (reporter phone only); hidden without a compass reading
let headMk = null;
const HEAD_SVG = '<svg width="40" height="40" viewBox="0 0 40 40" style="display:block;transition:transform .2s linear"><path d="M20 1 L13.5 10.5 L26.5 10.5 Z" fill="#1f5fd6" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></svg>';
// touch the marker only when something changed, and never while the map is zooming: a setLatLng in the middle of
// Leaflet's zoom animation makes the triangle jump against the canvas-drawn dot
let headAt = null, headRot = null, zooming = false;
map.on("zoomstart", () => { zooming = true; });
map.on("zoomend", () => { zooming = false; });
function renderHeading() {
  const h = state.reporter ? headingNow() : null;
  if (h == null || !meShown) { if (headMk) { map.removeLayer(headMk); headMk = null; headAt = null; headRot = null; } return; }
  if (zooming) return;
  if (!headMk) {
    headMk = L.marker([meShown.lat, meShown.lon], { icon: L.divIcon({ className: "headicon", html: HEAD_SVG, iconSize: [40, 40], iconAnchor: [20, 20] }), interactive: false, keyboard: false }).addTo(map);
    headAt = meShown;
  } else if (headAt !== meShown) { headMk.setLatLng([meShown.lat, meShown.lon]); headAt = meShown; }
  // continuous angle: 359 -> 1 turns 2 degrees, not 358 back the other way (the CSS transition animates it)
  const delta = headRot == null ? h : ((((h - headRot) % 360) + 540) % 360) - 180;
  if (headRot != null && Math.abs(delta) < 1) return;
  headRot = headRot == null ? h : headRot + delta;
  const svg = headMk.getElement() && headMk.getElement().firstChild;
  if (svg) svg.style.transform = `rotate(${headRot.toFixed(1)}deg)`;
}
setInterval(renderHeading, 200);

function goCompass() {
  if (compassOn) return;
  compassOn = true; compassMsg = "ไม่มีเข็มทิศ (เดินใช้ GPS)";
  window.addEventListener("ondeviceorientationabsolute" in window ? "deviceorientationabsolute" : "deviceorientation", onOrient);
}

function startMotion() {
  if (motionOn || !state.reporter) return;
  const D = window.DeviceMotionEvent, O = window.DeviceOrientationEvent;
  const go = () => { if (!motionOn) { window.addEventListener("devicemotion", onMotion); motionOn = true; motionMsg = "ไม่มีเซนเซอร์ก้าว (ใช้ GPS)"; } };
  if (D && typeof D.requestPermission === "function") { // iOS: both must be asked from the same tap
    const pm = D.requestPermission();
    const po = O && typeof O.requestPermission === "function" ? O.requestPermission() : Promise.resolve("granted");
    pm.then((s) => { if (s === "granted") go(); else motionMsg = "ไม่ได้อนุญาตเซนเซอร์ก้าว (ใช้ GPS)"; })
      .catch(() => { motionMsg = "แตะหน้าจอเพื่อเปิดเซนเซอร์ก้าว"; document.addEventListener("click", startMotion, { once: true }); });
    po.then((s) => { if (s === "granted") goCompass(); else compassMsg = "ไม่ได้อนุญาตเข็มทิศ (เดินใช้ GPS)"; }).catch(() => {});
  } else {
    if (D) go(); else motionMsg = "ไม่มีเซนเซอร์ก้าว (ใช้ GPS)";
    if (O) goCompass(); else compassMsg = "ไม่มีเข็มทิศ (เดินใช้ GPS)";
  }
}
function stopMotion() {
  window.removeEventListener("devicemotion", onMotion);
  window.removeEventListener("deviceorientationabsolute", onOrient); window.removeEventListener("deviceorientation", onOrient);
  motionOn = false; motionOk = false; stepDet = createStepDetector(); motionMsg = "เซนเซอร์ก้าว: รอ…";
  compassOn = false; compassAt = 0; heading = createHeading(); compassMsg = "เข็มทิศ: รอ…";
}
setInterval(() => { // end a walk 2 s after the last step even between GPS fixes
  if (!state.reporter) return;
  const was = tr.moving;
  tr = trackerTick(tr, Date.now());
  if (was !== tr.moving || tr.moving) renderGpsInfo();
}, 500);

function stopReporter() {
  if (watchId != null) navigator.geolocation.clearWatch(watchId);
  watchId = null;
  tr = createTracker(); stopMotion(); cancelMove();
  if (wakeLock) wakeLock.release().catch(() => {});
  wakeLock = null;
  state.reporter = false; state.reporterUser = null;
  store.set("repOn", "");
  $("repBox").style.display = "none"; $("credBox").style.display = ""; $("rep").classList.remove("show");
  $("modeBtn").textContent = "โหมดผู้รายงาน: ปิด";
  renderPinList(); // hide edit buttons
  connect();
}
function startReporter(user, pass) {
  state.reporter = true; state.reporterUser = { user, pass };
  store.set("repOn", "1"); // resume reporter mode after a reload
  $("credBox").style.display = "none"; $("repBox").style.display = "";
  $("modeBtn").textContent = "โหมดผู้รายงาน: เปิด (กดเพื่อปิด)";
  renderPinList(); // show edit buttons
  connect(); startGps(); acquireWake(); startMotion(); // startMotion inside the tap: iOS asks permission once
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

// Writes the whole pin list (retained). Callers pass a list built from state.pins read *after* any prompt.
function publishPins(list, okMsg, failPrefix) {
  state.pins = list;
  state.client.publish(`${P}/pins`, JSON.stringify(pinsMessage(list)), { qos: 1, retain: true }, (err) => {
    $("msg").textContent = err ? failPrefix + err.message : okMsg;
  });
  drawPins();
}
function pinsWritable(requireLoaded) {
  const c = state.client;
  if (!c || !c.connected) { $("msg").textContent = "ยังไม่เชื่อมต่อ แก้หมุดไม่ได้"; return false; }
  if (state.pinsDenied) { $("msg").textContent = "ไม่มีสิทธิ์แก้หมุด"; return false; }
  if (requireLoaded && !state.pinsLoaded) { $("msg").textContent = "ยังโหลดหมุดล่าสุดไม่เสร็จ ลองใหม่อีกครั้ง"; return false; }
  return true;
}

$("pinBtn").onclick = () => {
  if (!pinsWritable(false)) return;
  if (!state.pinsLoaded && !confirm("ยังไม่พบหมุดเดิมบน broker — ถ้าปักตอนนี้จะเขียนทับหมุดเดิม (ถ้ามี) ยืนยันว่าไม่มีหมุดเดิม?")) return;
  const stale = !state.summary || (staleSeconds(state.lastMsgMs, Date.now()) ?? Infinity) > 15;
  if (stale && !confirm("ข้อมูลล่าสุดเก่าเกิน 15 วินาที (หรือยังไม่มีข้อมูล) — ยืนยันปักหมุดด้วยข้อมูลนี้?")) return;
  if (!pinsWritable(false)) return; // connection may have dropped while a dialog was open
  const avg = standFix(Date.now()); // stand (average + collective acc), else most accurate own fix in the last 15 s
  const fix = avg || bestFix(myFixes, Date.now());
  if (!fix && !confirm("ยังไม่มีพิกัด GPS — ปักหมุดโดยไม่มีพิกัด?")) return;
  if (fix && fix.acc > MAX_ACC_M && !confirm(`GPS ยังไม่แม่น (±${Math.round(fix.acc)} m) — ปักหมุดเลยไหม? (แนะนำรอให้ต่ำกว่า ${MAX_ACC_M} m)`)) return;
  if (!pinsWritable(false)) return;
  const name =$("note").value || nextAutoName(state.pins);
  const pin = buildPin({ summary: state.summary, fix, note: "", name, by: state.reporterUser.user, nowMs: Date.now(), stale, avgN: avg ? avg.n : undefined, standId: avg ? avg.id : undefined });
  const list = addPin(state.pins, pin); // state.pins is the latest list from the broker
  $("note").value = "";
  publishPins(list, `ปักหมุด "${pin.name}" แล้ว (${list.length} จุด)${fix ? "" : " — ไม่มีพิกัด GPS"}${pin.ready ? "" : " — ยังไม่พร้อม"}`, "ปักหมุดไม่สำเร็จ: ");
};

function deletePin(id) {
  if (!state.reporter || !pinsWritable(true)) return;
  const p = state.pins.find((x) => x.id === id);
  if (!p) return;
  const name = pinDisplayName(p);
  if (!confirm(`ลบหมุด "${name}"? ลบแล้วกู้คืนไม่ได้`)) return;
  if (!pinsWritable(true)) return;
  if (!state.pins.some((x) => x.id === id)) { $("msg").textContent = "หมุดนี้ถูกลบไปแล้ว"; return; }
  publishPins(removePin(state.pins, id), `ลบหมุด "${name}" แล้ว`, "ลบหมุดไม่สำเร็จ: ");
}

function renamePinUi(id) {
  if (!state.reporter || !pinsWritable(true)) return;
  const p = state.pins.find((x) => x.id === id);
  if (!p) return;
  const v = prompt("ชื่อหมุดใหม่ (ไม่เกิน 40 ตัวอักษร)", pinDisplayName(p) === "ไม่มีชื่อ" ? "" : pinDisplayName(p));
  if (v == null) return; // cancelled
  if (!pinsWritable(true)) return;
  const list = renamePin(state.pins, id, v); // read state.pins after the prompt
  if (!list) { $("msg").textContent = "ชื่อว่างหรือไม่พบหมุด"; return; }
  publishPins(list, `เปลี่ยนชื่อหมุดเป็น "${list.find((x) => x.id === id).name}" แล้ว`, "เปลี่ยนชื่อไม่สำเร็จ: ");
}

// ---------- move a pin: [ย้าย] then tap the map ----------
// a tap only places a preview; nothing is saved until [ยืนยันตำแหน่ง]
let moveLL = null, moveMarker = null;
function clearPreview() { moveLL = null; if (moveMarker) { map.removeLayer(moveMarker); moveMarker = null; } $("moveOk").style.display = "none"; }
function cancelMove() { moveId = null; clearPreview(); $("moveBar").style.display = "none"; }
function movePinUi(id) {
  if (!state.reporter || !pinsWritable(true)) return;
  const p = state.pins.find((x) => x.id === id);
  if (!p) return;
  clearPreview();
  moveId = id;
  $("moveText").textContent = `แตะตำแหน่งใหม่ของ "${pinDisplayName(p)}" บนแผนที่`;
  $("moveBar").style.display = "flex";
  $("map").scrollIntoView({ behavior: "smooth", block: "start" });
}
$("moveCancel").onclick = cancelMove;
map.on("click", (e) => {
  if (!moveId) return; // plain taps never change pins
  moveLL = e.latlng;
  if (!moveMarker) moveMarker = L.circleMarker(moveLL, { radius: 12, color: "#1f5fd6", weight: 3, dashArray: "4 4", fillOpacity: 0.15, interactive: false }).addTo(map);
  else moveMarker.setLatLng(moveLL);
  $("moveText").textContent = "ตำแหน่งนี้ใช่ไหม? แตะใหม่เพื่อเปลี่ยน";
  $("moveOk").style.display = "";
});
$("moveOk").onclick = () => {
  const id = moveId, ll = moveLL;
  if (!id || !ll) return;
  cancelMove();
  if (!state.reporter || !pinsWritable(true)) return;
  const list = movePin(state.pins, id, ll.lat, ll.lng); // latest list, read at confirm time
  if (!list) { $("msg").textContent = "ไม่พบหมุด"; return; }
  publishPins(list, `ย้ายหมุด "${pinDisplayName(list.find((x) => x.id === id))}" แล้ว`, "ย้ายหมุดไม่สำเร็จ: ");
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
  const head = ["id", "name", "time", "lat", "lon", "acc", "manual", "gpsLat", "gpsLon", "gpsAcc", "avgN", "lowAcc", "ready", "by", "note", "color", ...SFS.flatMap((s) => [`sf${s}_pass`, `sf${s}_margin`])];
  const lines = state.pins.map((p) => { const pa = positionAcc(p); return [p.id, pinDisplayName(p), new Date(p.t).toISOString(), p.lat, p.lon, pa.acc, !!p.manual, p.gpsLat, p.gpsLon, p.gpsAcc, p.avgN, pa.lowAcc, p.ready, p.by, p.note, pinColor(p),
    ...SFS.flatMap((s) => { const v = (p.sf || {})[s] || {}; return [v.pass, v.margin]; })].map(q).join(","); });
  download("pins.csv", "text/csv", "﻿" + [head.map(q).join(","), ...lines].join("\n"));
};
$("geoBtn").onclick = () => {
  const gj = { type: "FeatureCollection", features: state.pins.filter((p) => p.lat != null).map((p) => ({
    type: "Feature", geometry: { type: "Point", coordinates: [p.lon, p.lat] }, properties: { ...p, name: pinDisplayName(p), color: pinColor(p) } })) };
  download("pins.geojson", "application/geo+json", JSON.stringify(gj, null, 2));
};

// Local-only demo (no network publish): open with ?demo to fill the table.
if (location.search.includes("demo")) {
  const sf = {}; for (const s of SFS) sf[s] = { n60: 4, up_rssi: -100 - s * 2, up_snr: 5 - s, dn_rssi: null, dn_snr: null, margin: s < 11 ? 12.5 : 6, pass: s < 11, pdr: 95 };
  state.summary = { ready: true, batt: null, wifi: null, sf }; state.summaryBoard = "w-demo"; state.lastMsgMs = Date.now(); renderTable();
  const now = Date.now(); // local-only demo pins, never published
  state.pins = replacePins([
    // pin made from the demo stand below, then moved by hand: the stand's results follow it
    { id: "d-1", t: now - 600000, lat: 13.7561, lon: 100.5016, acc: 4, lowAcc: false, ready: true, name: "จุด 1", note: "", by: "demo", sf, standId: now - 60000, manual: true, gpsLat: 13.7563, gpsLon: 100.5018, gpsAcc: 4 },
    { id: "d-2", t: now - 300000, lat: 13.7570, lon: 100.5030, acc: 41, lowAcc: true, ready: true, name: '<b>หน้า</b> "ประตู"', note: "", by: "demo", sf },
    { id: "d-3", t: now - 60000, lat: 13.7580, lon: 100.5045, acc: 8, lowAcc: false, ready: false, note: "หลังโกดัง", by: "demo", sf: null },
    { id: "d-4", t: now - 30000, lat: 13.7566, lon: 100.5024, acc: 12, lowAcc: false, ready: true, name: "ย้ายแล้ว", note: "", by: "demo", sf, manual: true, gpsLat: 13.7567, gpsLon: 100.5026, gpsAcc: 25 },
  ]);
  // local-only demo results around pin 1 (jittered like a phone standing still), never published
  for (let i = 0; i < 60; i++) {
    const t = now - 60000 + i * 1000, lat = 13.7563 + (Math.random() - 0.5) * 0.00025, lon = 100.5018 + (Math.random() - 0.5) * 0.00025;
    onGps({ t, lat, lon, acc: 12 }, t);
    onResult({ t, sf: 7 + (i % 6), res: i % 6 === 5 && i % 12 === 5 ? "lost" : "ok" }, t);
  }
}

renderTable(); renderStale(); updatePinBtn(); drawPins();
{
  const u = store.get("repUser"), p = store.get("repPass");
  if (store.get("repOn") === "1" && u && p) { $("rep").classList.add("show"); startReporter(u, p); }
  else connect();
}
