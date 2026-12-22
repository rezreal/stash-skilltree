// Stroking seen by the webcam: at least one wrist moving back and forth near
// the crotch, along the body axis (shoulders to hips) or outward from it. Pure.
//
// Positions are body-relative: the origin is the hip midpoint, y runs down the
// body axis, x across it, and the unit is 0.65 torso lengths (about 38 cm; x
// scaled by the frame aspect), so leaning, lying down or sitting nearer doesn't change them.
// That needs the shoulders and the hips in view; without them a frame is
// "unknown" with a framing hint (strokeFraming).
//
// The camera can't see depth. From the side, across the axis is outward from
// the body, so swings in x count too. From the front it is only sideways
// (typing, a mouse) and doesn't count; an outward stroke shows there as
// movement along the axis, as far as the camera looks down or up at it.
//
// A swing is the wrist reversing after travelling at least `amp` in y or x
// (hysteresis, like the nod detector, so jitter never counts). Stroking holds
// while swings keep coming (the last one at most `gapMs` ago) with the wrist
// in the stroke zone around the calibrated centre. hands_off asks for more than
// not stroking: both hands well away from the crotch and the breasts
// (handsOffReach).
//
// The calibration (the stroke-camera page) picks the stroking hand, the zone
// centre, the stroke size and the rate from 5 s of stroking and 3 s of rest.
// Without one, default sizes around the hips. Either hand counts: the other
// one is watched at the mirrored place.

import { POSE } from "./types.ts";
import type { NormPoint } from "./types.ts";

export interface StrokeCalibration {
  v: 1;
  /** the stroking wrist (POSE side, as seen by the camera model) */
  hand: "left" | "right";
  /** the wrist's centre while stroking, body-relative (hip midpoint, units above) */
  cx: number;
  cy: number;
  /** stroke size: peak-to-peak of the wrist while stroking, in the same unit */
  amplitude: number;
  /** strokes (up and down) per second while calibrating */
  rateHz: number;
  savedAt: string;
}

export const STROKE = {
  /** visibility shoulders and hips need */
  bodyVisibility: 0.5,
  /** visibility the wrist needs (a hand at the lap is often half hidden) */
  wristVisibility: 0.3,
  /** without a calibration: zone centre below the hip midpoint and stroke size */
  defaultCy: 0.1,
  defaultAmplitude: 0.2,
  /** the zone: this far from the centre still counts */
  zoneX: 0.6,
  zoneY: 0.6,
  /** the zone across the axis from the side, where strokes reach outward */
  sideZoneX: 0.9,
  /** in space: a hand this far behind the hips' line is off the lap */
  behind: 0.3,
  /** in space points wobble more: a swing must be this big (about 5 cm) and one more is needed */
  spaceSwing: 0.15,
  spaceSwings: 3,
  /** the unit: this share of the torso's length (shoulders to hips) */
  torsoUnit: 0.65,
  /** seen from the side: hips narrower than this share of the torso's length */
  sideHips: 0.25,
  /** a torso can't be shorter than this many hip widths; if it looks so, it points at the camera */
  torsoMinHips: 1.5,
  /** below this share of that length it has no direction: the picture's down is used */
  minTorso: 0.5,
  /** a swing needs this share of the calibrated stroke size, at least minSwing */
  swingShare: 0.45,
  minSwing: 0.035,
  /** stroking holds while the last swing is at most this old (ms); slower calibrated rates stretch it */
  gapMs: 1200,
  maxGapMs: 2500,
  /** the speed is measured over at most this long (ms) */
  rateMs: 4000,
  /** calibration: the stroke must be at least this big (about 2 cm; steadying the points shrinks fast small ones) and this fast, the hand seen this often */
  minAmplitude: 0.05,
  minRateHz: 0.5,
  minCoverage: 0.6,
  /** calibration: the stroke size is the median over windows this long (ms), and needs this many swings */
  windowMs: 1000,
  minSwings: 4,
  /** calibration: resting must move less than this share of the stroke size */
  maxRestShare: 0.5,
} as const;

/** hands_off: how far both hands must be, in the body unit (about 38 cm) */
export const HANDS_OFF = {
  /** the crotch, where the legs start: this far below the hip midpoint */
  crotchY: 0.15,
  /** no part of a hand nearer to it than this (about 21 cm) */
  crotch: 0.55,
  /** the breasts: to either side of the body's middle, this far above the hips */
  breastX: 0.25,
  breastY: -1.1,
  /** no part of a hand nearer to one than this (about 15 cm) */
  breast: 0.4,
  /** in space: how far out of the front the crotch and the breasts are */
  crotchOut: 0.2,
  breastOut: 0.3,
  /** hands once away stay so until this share of the distances, so a hand at the limit doesn't flicker */
  stay: 0.9,
} as const;

export type StrokeState = "in" | "out" | "unknown";

const visible = (p: NormPoint | undefined, min: number): p is NormPoint =>
  !!p && (p.visibility === undefined || p.visibility >= min);

interface BodyFrame {
  /** hip midpoint (aspect-scaled) */
  hx: number;
  hy: number;
  /** the unit, in frame heights */
  unit: number;
  /** the body axis, shoulders to hips, unit length */
  ax: number;
  ay: number;
  /** seen from the side */
  side: boolean;
}

/** where the body is and how it lies in the picture, or what's missing */
function bodyFrame(pose: readonly NormPoint[] | undefined, aspect: number): BodyFrame | "shoulders" | "hips" {
  const v = STROKE.bodyVisibility;
  const ls = pose?.[POSE.leftShoulder];
  const rs = pose?.[POSE.rightShoulder];
  if (!visible(ls, v) || !visible(rs, v)) return "shoulders";
  const lh = pose?.[POSE.leftHip];
  const rh = pose?.[POSE.rightHip];
  if (!visible(lh, v) || !visible(rh, v)) return "hips";
  const hips = Math.hypot((lh.x - rh.x) * aspect, lh.y - rh.y);
  const hx = ((lh.x + rh.x) / 2) * aspect;
  const hy = (lh.y + rh.y) / 2;
  const tx = hx - ((ls.x + rs.x) / 2) * aspect;
  const ty = hy - (ls.y + rs.y) / 2;
  const torso = Math.hypot(tx, ty);
  const length = Math.max(torso, STROKE.torsoMinHips * hips);
  if (!(length > 0)) return "hips";
  const long = torso >= STROKE.minTorso * length;
  return { hx, hy, unit: STROKE.torsoUnit * length, ax: long ? tx / torso : 0, ay: long ? ty / torso : 1, side: hips < STROKE.sideHips * torso };
}

/** a wrist body-relative (hip midpoint, 0.65 torso lengths; y down the body axis, x across), undefined when it can't be placed */
export function wristRel(
  pose: readonly NormPoint[] | undefined,
  hand: "left" | "right",
  aspect = 4 / 3,
): RelPoint | undefined {
  const b = bodyFrame(pose, aspect);
  if (typeof b === "string") return undefined;
  return placeIn(b, pose?.[hand === "left" ? POSE.leftWrist : POSE.rightWrist], aspect);
}

function placeIn(b: BodyFrame, w: NormPoint | undefined, aspect: number): RelPoint | undefined {
  if (!visible(w, STROKE.wristVisibility)) return undefined;
  const dx = (w.x * aspect - b.hx) / b.unit;
  const dy = (w.y - b.hy) / b.unit;
  return { x: dx * b.ay - dy * b.ax, y: dx * b.ax + dy * b.ay, ...(b.side ? { side: true } : {}) };
}

/** the points of each seen hand (wrist first, then knuckles), placed like wristRel */
export function handPointsRel(pose: readonly NormPoint[] | undefined, aspect = 4 / 3): HandPoints {
  const b = bodyFrame(pose, aspect);
  const out: HandPoints = {};
  if (typeof b === "string") return out;
  for (const [hand, parts] of [
    ["left", [POSE.leftWrist, POSE.leftIndex, POSE.leftPinky]],
    ["right", [POSE.rightWrist, POSE.rightIndex, POSE.rightPinky]],
  ] as const) {
    const [wrist, ...rest] = parts.map((i) => placeIn(b, pose?.[i], aspect));
    if (wrist) out[hand] = [wrist, ...rest.filter((p) => p !== undefined)];
  }
  return out;
}

export type HandPoints = { left?: RelPoint[]; right?: RelPoint[] };

/** how near the nearest hand is to the crotch and to a breast, in the body unit */
export interface HandsOffReach {
  crotch: number;
  breast: number;
}

/** undefined for a hand that isn't seen */
export function handReach(points: readonly RelPoint[] | undefined): HandsOffReach | undefined {
  if (!points?.length) return undefined;
  const H = HANDS_OFF;
  return {
    crotch: Math.min(...points.map((p) => Math.hypot(p.x, p.y - H.crotchY, p.out === undefined ? 0 : p.out - H.crotchOut))),
    breast: Math.min(...points.map((p) => Math.hypot(Math.abs(p.x) - H.breastX, p.y - H.breastY, p.out === undefined ? 0 : p.out - H.breastOut))),
  };
}

/** `share` 1: the full distances */
export const handAway = (r: HandsOffReach, share = 1): boolean => r.crotch >= share * HANDS_OFF.crotch && r.breast >= share * HANDS_OFF.breast;

export const FRAMING_HINTS = {
  notInView: "Sit in front of the camera",
  shoulders: "Move back a little so the camera sees your shoulders",
  hips: "Tilt the camera down so it sees your lap",
  hands: "Keep your hands where the camera can see them",
} as const;

/** can the camera judge stroking? The first thing missing, in plain words. */
export function strokeFraming(pose: readonly NormPoint[] | undefined, aspect = 4 / 3): { ok: boolean; hint?: string } {
  if (!pose || pose.length === 0) return { ok: false, hint: FRAMING_HINTS.notInView };
  const b = bodyFrame(pose, aspect);
  if (b === "shoulders") return { ok: false, hint: FRAMING_HINTS.shoulders };
  if (b === "hips") return { ok: false, hint: FRAMING_HINTS.hips };
  if (!wristRel(pose, "left", aspect) && !wristRel(pose, "right", aspect)) return { ok: false, hint: FRAMING_HINTS.hands };
  return { ok: true };
}

// --- swings ----------------------------------------------------------------------

interface Swings {
  push(t: number, y: number): void;
  /** times of the swings so far (ms), oldest first, at most the last `keep` */
  readonly times: readonly number[];
  /** size of the swing going on, or of the turn beginning (before the first swing: the range so far) */
  readonly travel: number;
  reset(): void;
}

function createSwings(amp: number, keep = 16): Swings {
  let dir: 0 | 1 | -1 = 0;
  let hi = -Infinity;
  let lo = Infinity;
  let ext = 0;
  let travel = 0;
  /** where the current swing began */
  let from = 0;
  let times: number[] = [];
  const swing = (t: number) => {
    times.push(t);
    if (times.length > keep) times = times.slice(-keep);
  };
  return {
    push(t, y) {
      if (!Number.isFinite(y)) return;
      if (dir === 0) {
        hi = Math.max(hi, y);
        lo = Math.min(lo, y);
        travel = hi - lo;
        if (hi - lo >= amp) {
          // moving towards the latest value's side
          dir = y >= hi ? 1 : -1;
          from = dir === 1 ? lo : hi;
          ext = y;
          swing(t);
        }
        return;
      }
      const on = dir === 1 ? y - ext : ext - y;
      // clearly moving on: the whole swing; else the way back so far
      travel = on > 0.1 * amp ? Math.abs(y - from) : Math.max(0, -on);
      if (dir === 1 ? y > ext : y < ext) ext = y;
      else if (Math.abs(ext - y) >= amp) {
        dir = dir === 1 ? -1 : 1;
        from = ext;
        ext = y;
        swing(t);
      }
    },
    get times() {
      return times;
    },
    get travel() {
      return travel;
    },
    reset() {
      dir = 0;
      hi = -Infinity;
      lo = Infinity;
      ext = 0;
      travel = 0;
      times = [];
    },
  };
}

// --- the per-frame tracker -------------------------------------------------------------

/** a wrist in wristRel's units; `side`: seen from the side, so x is outward from the body */
export interface RelPoint {
  x: number;
  y: number;
  side?: boolean;
  /** known in space (body3d.ts): how far out of the body's front; x is then only sideways */
  out?: number;
}

/** wrists body-relative (wristRel's units), by hand; a missing hand is not seen */
export type RelHands = { left?: RelPoint; right?: RelPoint };

/** the wrists in space, from two webcams combined at time t (body3d.ts) */
export interface SpaceHands {
  t: number;
  hands: RelHands;
}

export interface StrokeTracker {
  /** one webcam frame; returns whether the viewer is stroking right now */
  push(t: number, pose: readonly NormPoint[] | undefined, aspect?: number, space?: SpaceHands): StrokeState;
  /**
   * the same from wrists already placed body-relative (WebXR hand tracking,
   * xrBody.ts); `hint` says why neither hand is there
   */
  pushRel(t: number, hands: RelHands, hint?: string): StrokeState;
  /** strokes (there and back) per minute over the last few seconds, undefined before three swings */
  ratePerMin(t: number): number | undefined;
  /** what keeps the camera from judging (framing), when the last frame was unknown */
  readonly hint: string | undefined;
  /** the last frame's stroking was seen only in space, not in the picture */
  readonly inSpace: boolean;
  /** what the last frame was judged by; undefined when no hand could be placed */
  readonly measure: StrokeMeasure | undefined;
  reset(): void;
}

/** The hand nearest to stroking on one frame, in wristRel's unit. */
export interface StrokeMeasure {
  /** in the zone around the lap where strokes count */
  inZone: boolean;
  /** how far the wrist moved since its last turn */
  travel: number;
  /** the travel a swing needs */
  swing: number;
}

export function createStrokeTracker(cal?: StrokeCalibration, inSpaceOnly = false): StrokeTracker {
  const S = STROKE;
  const hands = ["left", "right"] as const;
  const cy = cal?.cy ?? S.defaultCy;
  const amplitude = cal?.amplitude ?? S.defaultAmplitude;
  const amp = inSpaceOnly ? S.spaceSwing : Math.max(S.minSwing, S.swingShare * amplitude);
  const need = inSpaceOnly ? S.spaceSwings : 2;
  // a calibrated slow stroke may leave more time between swings
  const gap = cal ? Math.min(S.maxGapMs, Math.max(S.gapMs, 1000 / cal.rateHz)) : S.gapMs;
  const swings = {
    left: { along: createSwings(amp), outward: createSwings(amp) },
    right: { along: createSwings(amp), outward: createSwings(amp) },
  };
  const all = [swings.left.along, swings.left.outward, swings.right.along, swings.right.outward];
  let hint: string | undefined;
  let measure: StrokeMeasure | undefined;
  /** the same over the wrists in space; the calibration is one camera's, so without it */
  let space: { tracker: StrokeTracker; t: number; state: StrokeState } | undefined;
  let inSpace = false;

  const inZone = (h: "left" | "right", p: RelPoint) => {
    // the other hand strokes at the mirrored place; from the side both are in front
    const cx = cal ? (h === cal.hand || p.side ? cal.cx : -cal.cx) : 0;
    if (p.out !== undefined && (p.out > S.sideZoneX || p.out < -S.behind)) return false;
    return Math.abs(p.x - cx) <= (p.side ? S.sideZoneX : S.zoneX) && Math.abs(p.y - cy) <= S.zoneY;
  };

  function judge(t: number, placed: RelHands, framing: () => string): StrokeState {
    let seen = false;
    let stroking = false;
    measure = undefined;
    for (const h of hands) {
      const p = placed[h];
      if (!p || !Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      seen = true;
      if (!inZone(h, p)) {
        measure ??= { inZone: false, travel: 0, swing: amp };
        continue;
      }
      const { along, outward } = swings[h];
      along.push(t, p.y);
      const out = p.out ?? (p.side ? p.x : undefined);
      if (out !== undefined) outward.push(t, out);
      for (const sw of out !== undefined ? [along, outward] : [along]) {
        if (!measure?.inZone || sw.travel > measure.travel) measure = { inZone: true, travel: sw.travel, swing: amp };
        // the last swings close together, the last one recent
        const recent = sw.times.slice(-need);
        if (recent.length === need && t - recent[need - 1]! <= gap && recent.every((x, i) => i === 0 || x - recent[i - 1]! <= 2 * gap)) stroking = true;
      }
    }
    if (!seen) {
      hint = framing();
      return "unknown";
    }
    hint = undefined;
    return stroking ? "in" : "out";
  }

  return {
    push(t, pose, aspect = 4 / 3, seen) {
      const placed: RelHands = {};
      for (const h of hands) {
        const p = wristRel(pose, h, aspect);
        if (p) placed[h] = p;
      }
      const state = judge(t, placed, () => strokeFraming(pose, aspect).hint ?? FRAMING_HINTS.hands);
      inSpace = false;
      if (!seen) return state;
      space ??= { tracker: createStrokeTracker(undefined, true), t: -Infinity, state: "unknown" };
      if (seen.t > space.t) {
        space.t = seen.t;
        space.state = space.tracker.pushRel(seen.t, seen.hands);
      }
      // a stroke seen either way is one: the picture misses those towards the camera
      if (state === "in" || space.state === "unknown" || (state === "out" && space.state === "out")) return state;
      inSpace = space.state === "in";
      measure = space.tracker.measure;
      hint = undefined;
      return space.state;
    },
    pushRel(t, placed, why) {
      return judge(t, placed, () => why ?? FRAMING_HINTS.hands);
    },
    ratePerMin(t) {
      // seen only in space: the picture's swings are something else
      if (inSpace) return space?.tracker.ratePerMin(t);
      let best: number | undefined;
      for (const sw of all) {
        // the last four strokes at most, so it follows a change of pace
        const recent = sw.times.filter((x) => t - x <= S.rateMs).slice(-9);
        if (recent.length < 3) continue;
        const span = Math.max(recent[recent.length - 1]! - recent[0]!, 1);
        // two swings per stroke
        const perMin = ((recent.length - 1) / 2 / span) * 60_000;
        best = best === undefined ? perMin : Math.max(best, perMin);
      }
      return best;
    },
    get hint() {
      return hint;
    },
    get inSpace() {
      return inSpace;
    },
    get measure() {
      return measure;
    },
    reset() {
      for (const sw of all) sw.reset();
      space = undefined;
      inSpace = false;
      hint = undefined;
      measure = undefined;
    },
  };
}

// --- calibration -------------------------------------------------------------------------

export interface PoseSample {
  t: number;
  pose?: readonly NormPoint[];
  aspect?: number;
}

const quantile = (xs: number[], q: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))]!;
};

/** robust peak-to-peak: 90th minus 10th percentile */
const spread = (xs: number[]): number => (xs.length < 2 ? 0 : quantile(xs, 0.9) - quantile(xs, 0.1));

/**
 * How far a point goes back and forth: the median of its spread over short
 * windows. Over the whole recording, the hand on its way to the lap (from the
 * mouse, after pressing Start) or a swaying body would count as a huge stroke
 * that all others are too small for.
 */
function strokeSize(pts: readonly { t: number; v: number }[]): number {
  const end = pts[pts.length - 1]?.t ?? 0;
  const sizes = pts
    .filter((p) => p.t + STROKE.windowMs <= end + 1)
    .map((p) => spread(pts.filter((q) => q.t >= p.t && q.t <= p.t + STROKE.windowMs).map((q) => q.v)));
  return sizes.length ? quantile(sizes, 0.5) : spread(pts.map((p) => p.v));
}

/** strokes (there and back) per second, pauses left out; 0 with too few swings */
function strokeRate(times: readonly number[]): number {
  if (times.length < STROKE.minSwings) return 0;
  const gaps = times.slice(1).map((t, i) => t - times[i]!);
  const usual = gaps.filter((g) => g <= 2 * quantile(gaps, 0.5));
  return 500 / (usual.reduce((a, b) => a + b, 0) / usual.length);
}

/**
 * A calibration from samples while stroking and while resting, or why not.
 * The stroking hand is the wrist that moved most along the body axis (or
 * outward, seen from the side); it must be seen in at
 * least minCoverage of the stroking frames, move at least minAmplitude at
 * minRateHz or faster, and move clearly less while resting.
 */
export function calibrateStroke(
  stroking: readonly PoseSample[],
  resting: readonly PoseSample[],
  savedAt: string,
): { ok: true; calibration: StrokeCalibration } | { ok: false; problem: string } {
  const place = (s: PoseSample): RelSample => {
    const out: RelSample = { t: s.t };
    for (const hand of ["left", "right"] as const) {
      const p = wristRel(s.pose, hand, s.aspect);
      if (p) out[hand] = p;
    }
    return out;
  };
  const last = stroking[stroking.length - 1];
  return calibrateStrokeRel(stroking.map(place), resting.map(place), savedAt, {
    framing: () => strokeFraming(last?.pose, last?.aspect).hint ?? FRAMING_HINTS.hands,
    unseen: "The camera didn't see your hand at your lap often enough.",
    frames: "Too few camera frames. Keep the camera on and try again.",
  });
}

/** a sample with the wrists already body-relative (wristRel's units) */
export type RelSample = { t: number } & RelHands;

/**
 * calibrateStroke over wrists already placed body-relative (the webcam's
 * wristRel or WebXR hand tracking, xrBody.ts). `words` adapts the problems
 * to the sensor.
 */
export function calibrateStrokeRel(
  stroking: readonly RelSample[],
  resting: readonly RelSample[],
  savedAt: string,
  words: { framing: () => string; unseen: string; frames: string } = {
    framing: () => FRAMING_HINTS.hands,
    unseen: "Your hand at your lap wasn't seen often enough.",
    frames: "Too few frames. Try again.",
  },
): { ok: true; calibration: StrokeCalibration } | { ok: false; problem: string } {
  const S = STROKE;
  if (stroking.length < 10) return { ok: false, problem: words.frames };
  let best: { hand: "left" | "right"; pts: { t: number; x: number; y: number }[]; axis: "x" | "y"; amp: number } | undefined;
  for (const hand of ["left", "right"] as const) {
    const pts = stroking.flatMap((s) => {
      const p = s[hand];
      return p ? [{ t: s.t, ...p }] : [];
    });
    const side = pts.filter((p) => p.side).length > pts.length / 2;
    for (const axis of side ? (["y", "x"] as const) : (["y"] as const)) {
      const amp = strokeSize(pts.map((p) => ({ t: p.t, v: p[axis] })));
      if (!best || amp > best.amp) best = { hand, pts, axis, amp };
    }
  }
  if (!best || best.pts.length < S.minCoverage * stroking.length) {
    return { ok: false, problem: `${words.unseen} ${words.framing()}.` };
  }
  if (best.amp < S.minAmplitude) return { ok: false, problem: "No clear back-and-forth movement. Stroke with longer movements, then try again." };
  const sw = createSwings(Math.max(S.minSwing, S.swingShare * best.amp), Infinity);
  for (const p of best.pts) sw.push(p.t, p[best.axis]);
  const rateHz = strokeRate(sw.times);
  if (rateHz < S.minRateHz) return { ok: false, problem: "That was too slow to tell from resting. Stroke at your usual pace, then try again." };
  const rest = resting.flatMap((s) => {
    const p = s[best.hand];
    return p ? [{ t: s.t, v: p[best.axis] }] : [];
  });
  if (rest.length >= 5 && strokeSize(rest) > S.maxRestShare * best.amp) {
    return { ok: false, problem: "Your hand moved almost as much while resting. Keep it still during the rest, then try again." };
  }
  return {
    ok: true,
    calibration: {
      v: 1,
      hand: best.hand,
      cx: quantile(best.pts.map((p) => p.x), 0.5),
      cy: quantile(best.pts.map((p) => p.y), 0.5),
      amplitude: best.amp,
      rateHz,
      savedAt,
    },
  };
}

/** parses a stored calibration; undefined when missing or malformed */
export function parseStrokeCalibration(text: string | undefined): StrokeCalibration | undefined {
  if (!text) return undefined;
  try {
    const c = JSON.parse(text) as Partial<StrokeCalibration>;
    const num = (x: unknown) => typeof x === "number" && Number.isFinite(x);
    if (c.v !== 1 || (c.hand !== "left" && c.hand !== "right")) return undefined;
    if (!num(c.cx) || !num(c.cy) || !num(c.amplitude) || !num(c.rateHz) || !(c.amplitude! > 0) || !(c.rateHz! > 0)) return undefined;
    return { v: 1, hand: c.hand, cx: c.cx!, cy: c.cy!, amplitude: c.amplitude!, rateHz: c.rateHz!, savedAt: String(c.savedAt ?? "") };
  } catch {
    return undefined;
  }
}
