// What the checks take from a 3D body combined from two webcams
// (perception/combine.ts). Pure.
//
// A picture's points are measured, a 3D body is partly guessed. So the 3D body
// adds what one picture can't show and leaves the rest to the picture:
// - strokes straight out from the body, whichever way the camera looks (stroke.ts)
// - body poses the camera sees from the wrong side: the 3D body is looked at
//   from the side that shows them, by the same rules (posture.ts)
// - a hand that is in line with the face or the other hand, but not near it

import { assessPosture, POSTURE_HINTS, type PoseAction, type PostureVerdict } from "./posture.ts";
import { STROKE, type HandPoints, type RelPoint, type SpaceHands } from "./stroke.ts";
import { POSE } from "./types.ts";
import type { Body3D, NormPoint, Point3, PromptAction, ViewerFrame } from "./types.ts";

export const BODY3D = {
  /** a combined body this old no longer counts, ms */
  staleMs: 500,
  minVisibility: 0.5,
  /** a wrist farther than this from the nose isn't at the mouth or nose, in torso lengths (about 38 cm) */
  handAtFace: 0.65,
  /** wrists farther apart than this aren't together, in torso lengths (about 32 cm) */
  handsTogether: 0.55,
} as const;

type V = [number, number, number];
const sub = (a: V, b: V): V => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const mid = (a: V, b: V): V => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
const unit = (a: V): V | undefined => {
  const n = Math.hypot(...a);
  return n > 1e-6 ? [a[0] / n, a[1] / n, a[2] / n] : undefined;
};

/** the frame's combined body while it is fresh */
export function freshBody(f: ViewerFrame): Body3D | undefined {
  return f.body && f.t - f.body.t <= BODY3D.staleMs ? f.body : undefined;
}

function seen(b: Body3D, i: number, min: number = BODY3D.minVisibility): V | undefined {
  const p = b.points[i];
  return p && (p.visibility ?? 1) >= min ? [p.x, p.y, p.z] : undefined;
}

interface Torso {
  hips: V;
  /** shoulders to hips */
  length: number;
  /** down the body, to the body's left, out of its front */
  down: V;
  left: V;
  out: V;
}

function torsoOf(b: Body3D): Torso | undefined {
  const [ls, rs, lh, rh] = [POSE.leftShoulder, POSE.rightShoulder, POSE.leftHip, POSE.rightHip].map((i) => seen(b, i));
  if (!ls || !rs || !lh || !rh) return undefined;
  const hips = mid(lh, rh);
  const axis = sub(hips, mid(ls, rs));
  const down = unit(axis);
  // only the direction from right to left counts, not how wide
  const across = unit(sub(lh, rh));
  const wide = unit(sub(ls, rs));
  if (!down || !across || !wide) return undefined;
  const l: V = [across[0] + wide[0], across[1] + wide[1], across[2] + wide[2]];
  const k = dot(l, down);
  const left = unit([l[0] - k * down[0], l[1] - k * down[1], l[2] - k * down[2]]);
  if (!left) return undefined;
  return { hips, length: Math.hypot(...axis), down, left, out: cross(down, left) };
}

/** each seen hand's wrist and knuckles in stroke.ts's body unit; `out` is the distance out of the body's front */
export function bodyHandPoints(b: Body3D): HandPoints {
  const t = torsoOf(b);
  const out: HandPoints = {};
  if (!t) return out;
  const k = 1 / (STROKE.torsoUnit * t.length);
  const place = (i: number): RelPoint | undefined => {
    const p = seen(b, i, STROKE.wristVisibility);
    if (!p) return undefined;
    const d = sub(p, t.hips);
    return { x: k * dot(d, t.left), y: k * dot(d, t.down), out: k * dot(d, t.out) };
  };
  for (const [hand, parts] of [
    ["left", [POSE.leftWrist, POSE.leftIndex, POSE.leftPinky]],
    ["right", [POSE.rightWrist, POSE.rightIndex, POSE.rightPinky]],
  ] as const) {
    const [wrist, ...rest] = parts.map(place);
    if (wrist) out[hand] = [wrist, ...rest.filter((p) => p !== undefined)];
  }
  return out;
}

/** the wrists for a stroke tracker, while a fresh combined body has them */
export function spaceHands(f: ViewerFrame): SpaceHands | undefined {
  const b = freshBody(f);
  if (!b) return undefined;
  const p = bodyHandPoints(b);
  return { t: b.t, hands: { ...(p.left ? { left: p.left[0]! } : {}), ...(p.right ? { right: p.right[0]! } : {}) } };
}

// --- looking at the body from where we like ----------------------------------------

/** poses the camera must see from the side */
const FROM_SIDE: readonly PromptAction[] = ["puppy", "down_dog", "plank", "plow", "happy_baby", "savasana", "cobra", "shoulder_stand"];
/** poses it must see from the front */
const FROM_FRONT: readonly PromptAction[] = ["warrior", "tree", "butterfly", "straddle", "straddle_up", "hug_self"];

export const viewFor = (a: PromptAction | undefined): "side" | "front" | undefined =>
  a === undefined ? undefined : FROM_SIDE.includes(a) ? "side" : FROM_FRONT.includes(a) ? "front" : undefined;

/**
 * The body as a level camera at its front or side would see it: x to that
 * camera's right, y down, in metres (aspect 1).
 */
export function viewOf(b: Body3D, from: "front" | "side"): NormPoint[] | undefined {
  const t = torsoOf(b);
  if (!t) return undefined;
  // the body's left, level; lying on the side it points up: then square to the body
  const level = (v: V): V | undefined => (Math.hypot(v[0], v[2]) > 0.35 ? unit([v[0], 0, v[2]]) : undefined);
  const sideOut: V = cross([0, 1, 0], t.down);
  const left = level(t.left) ?? level(sideOut) ?? level(t.down);
  if (!left) return undefined;
  const ahead = cross([0, 1, 0], left);
  const x = from === "front" ? left : ahead;
  return b.points.map((p: Point3) => ({
    x: p.x * x[0] + p.y * x[1] + p.z * x[2],
    y: p.y,
    ...(p.visibility === undefined ? {} : { visibility: p.visibility }),
  }));
}

/** a body pose the camera can't judge from where it stands, judged from the side that shows it */
export function assessBody(action: PoseAction, b: Body3D): PostureVerdict | undefined {
  const from = viewFor(action);
  const view = from && viewOf(b, from);
  if (!view) return undefined;
  const v = assessPosture(action, view, 1);
  return v.state === "unknown" ? undefined : v;
}

/** the camera only lacks the right side of the body, not the body */
export const wrongSide = (v: PostureVerdict): boolean =>
  v.state === "unknown" && (v.hint === POSTURE_HINTS.turnSide || v.hint === POSTURE_HINTS.faceCamera);

// --- hands that only look near ------------------------------------------------------

function torsoLength(b: Body3D): number | undefined {
  const t = torsoOf(b);
  return t && t.length > 0.2 ? t.length : undefined;
}

/** nearest wrist to the nose as a share of handAtFace (over 1: too far); undefined unless both wrists are seen */
export function handToFace3D(b: Body3D): number | undefined {
  const len = torsoLength(b);
  const nose = seen(b, POSE.nose);
  const l = seen(b, POSE.leftWrist);
  const r = seen(b, POSE.rightWrist);
  if (!len || !nose || !l || !r) return undefined;
  return Math.min(Math.hypot(...sub(l, nose)), Math.hypot(...sub(r, nose))) / (BODY3D.handAtFace * len);
}

/** distance between the wrists as a share of handsTogether (over 1: apart) */
export function handsApart3D(b: Body3D): number | undefined {
  const len = torsoLength(b);
  const l = seen(b, POSE.leftWrist);
  const r = seen(b, POSE.rightWrist);
  return len && l && r ? Math.hypot(...sub(l, r)) / (BODY3D.handsTogether * len) : undefined;
}
