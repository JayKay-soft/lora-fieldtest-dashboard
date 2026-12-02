// Stand tracker: when is the reporter standing still, and where. Pure, no DOM.
// Steps from the accelerometer end a stand at once; GPS alone (updateStillAvg's far rule) is the fallback
// for phones without a motion sensor and for riding a vehicle (no steps but GPS moves).
import { updateStillAvg, usableFix, collectiveAcc, standOf, distanceM } from "./gps.mjs?v=1202-1222";
import { createPdr, pdrStep, pdrGps } from "./pdr.mjs?v=1202-1222";

const WALK_STEPS = 3;        // this many steps within WALK_WINDOW_MS = walking
const WALK_WINDOW_MS = 3000;
const STOP_MS = 2000;        // no step for this long = stopped
const SHUFFLE_MAX_STEPS = 6; // a walk this short (<= ~4 m) resumes the same stand
const MERGE_MIN_FIXES = 5;
const MERGE_ACC_FLOOR_M = 5;

export function createTracker() {
  return { avg: null, prev: null, moving: false, moveSteps: 0, steps: [], lastStep: -Infinity, pdr: null };
}

/**
 * A step from the accelerometer, with the compass heading at that moment (null = no compass).
 * Walking starts dead reckoning from the stand; a missing heading drops it (raw GPS is shown instead).
 */
export function trackerStep(tr, tMs, headingDeg = null) {
  const steps = [...tr.steps.filter((s) => tMs - s < WALK_WINDOW_MS), tMs];
  const hasHeading = Number.isFinite(headingDeg);
  if (tr.moving) {
    const pdr = tr.pdr && hasHeading ? pdrStep(tr.pdr, headingDeg) : null;
    return { ...tr, steps, lastStep: tMs, moveSteps: tr.moveSteps + 1, pdr };
  }
  if (steps.length >= WALK_STEPS) {
    let pdr = null;
    if (tr.avg && hasHeading) {
      pdr = createPdr(standOf(tr.avg), tMs);
      for (let i = 0; i < steps.length; i++) pdr = pdrStep(pdr, headingDeg); // the steps that revealed the walk count too
    }
    return { ...tr, steps, lastStep: tMs, moving: true, moveSteps: steps.length, pdr };
  }
  return { ...tr, steps, lastStep: tMs };
}

/** Where to show the walker while walking with dead reckoning: { lat, lon, acc }, else null. */
export function trackerWalk(tr) {
  return tr.moving && tr.pdr ? { lat: tr.pdr.lat, lon: tr.pdr.lon, acc: tr.pdr.sigma } : null;
}

/** Call often (each fix and on a timer): ends a walk after 2 s without steps. */
export function trackerTick(tr, tMs) {
  if (!tr.moving || tMs - tr.lastStep <= STOP_MS) return tr;
  const base = { ...tr, moving: false, moveSteps: 0, steps: [], pdr: null };
  if (tr.moveSteps <= SHUFFLE_MAX_STEPS) return { ...base, avg: tr.avg ? { ...tr.avg, t: tMs } : null }; // walk time is not standing time
  // a long walk: the new spot starts from the dead-reckoned position (a pseudo-fix weighted by its accuracy)
  const seed = tr.pdr ? updateStillAvg(null, { t: tMs, lat: tr.pdr.lat, lon: tr.pdr.lon, acc: tr.pdr.sigma }) : null;
  return { ...base, avg: seed, prev: tr.avg || tr.prev };
}

function mergeAvg(a, b) {
  const W = a.w + b.w;
  return {
    ...a,
    lat: (a.lat * a.w + b.lat * b.w) / W, lon: (a.lon * a.w + b.lon * b.w) / W, w: W,
    n: a.n + b.n, acc: Math.min(a.acc, b.acc), dur: a.dur + b.dur, t: Math.max(a.t, b.t), far: [],
    merged: [...(a.merged || []), b.id, ...(b.merged || [])],
  };
}

/** Add a GPS fix. While walking, fixes are not averaged. A new stand that turns out to be the previous spot is merged back. */
export function trackerFix(tr, fix) {
  if (!usableFix(fix)) return tr;
  if (tr.moving) return tr.pdr ? { ...tr, pdr: pdrGps(tr.pdr, fix) } : tr; // walking: GPS only corrects dead reckoning
  let avg = updateStillAvg(tr.avg, fix), prev = tr.prev;
  if (tr.avg && avg && avg.id !== tr.avg.id) prev = tr.avg; // GPS rule restarted: keep the old spot for merging
  if (prev && avg && avg.id !== prev.id && avg.n >= MERGE_MIN_FIXES) {
    const a = collectiveAcc(prev), b = collectiveAcc(avg);
    // merge only when the new spot is about as well known as the old one and the two cannot be told apart
    if (b <= Math.max(2 * a, MERGE_ACC_FLOOR_M) && distanceM(prev, avg) <= Math.max(a, b)) { avg = mergeAvg(prev, avg); prev = null; }
  }
  return { ...tr, avg, prev };
}

/** The current stand, or null while walking. */
export function trackerStand(tr) {
  return tr.moving ? null : standOf(tr.avg);
}
