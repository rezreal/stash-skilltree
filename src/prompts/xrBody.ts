// Webcam action evidence from WebXR hand tracking and the head pose, for a
// viewer in a VR headset (no webcam sees them there). Pure, no DOM, no WebXR
// types: the adapter (src/perception/xrViewer.ts) reads the joints and the
// viewer pose and hands them in as plain positions and quaternions.
//
// Conventions are WebXR's (src/gaze/xrMath.ts): right-handed, metres, +Y up,
// the head looks down its local -Z. The viewer pose sits between the eyes.
//
// Every XR snapshot becomes a ViewerFrame, so the existing action checks
// (actionCheck.ts) judge it with their usual hold / share / hysteresis logic:
// - nod / shake_head: pitch and yaw of the head (yaw unwrapped across ±180°,
//   so turning around never makes a swing);
// - hand_raised, hand_to_mouth, sniff: the booleans the webcam frames carry, here
//   from distances between hand joints and the head;
// - arms_up, hands_on_head, hands_together: per-pose verdicts in
//   ViewerFrame.xr.poses (with hints), read instead of the webcam pose;
// - stroking / hands_off: each wrist body-relative in ViewerFrame.xr.hands,
//   in the same units as the webcam's (origin at the hip midpoint, nominal
//   shoulder widths, y down), so stroke.ts's swing detector runs unchanged.
//   The hips are not tracked: they are estimated from a neck point below and
//   behind the eyes, smoothed over ~2 s so head motion (a nod while
//   stroking) doesn't move the reference.
// Everything else (eyes, mouth, still, kneel, stand, lie_down, yoga poses)
// is not judged from XR: xrCanJudge says so, and such prompts are skipped
// as not checkable, like a webcam prompt without a camera.

import { add, cross, dot, length, normalize, rotate, scale, sub, type Quat, type Vec3 } from "../gaze/xrMath.ts";
import type { PromptAction, ViewerFrame, XRPoseAction } from "./types.ts";

export type { XRPoseAction } from "./types.ts";

/** The hand joints used (WebXR XRHand joint names in brackets). */
export interface XRHandJoints {
  /** "wrist" */
  wrist?: Vec3;
  /** "middle-finger-metacarpal": the palm centre */
  palm?: Vec3;
  /** "thumb-tip", "index-finger-tip", "middle-finger-tip" */
  thumbTip?: Vec3;
  indexTip?: Vec3;
  middleTip?: Vec3;
}

export interface XRHeadPose {
  position: Vec3;
  orientation: Quat;
}

/** One XR frame, as plain data. */
export interface XRBodySnapshot {
  /** ms, performance.now() timebase */
  t: number;
  /** the viewer pose; undefined when not tracked */
  head?: XRHeadPose;
  /** the hands as the XR system names them (the viewer's own left / right) */
  left?: XRHandJoints;
  right?: XRHandJoints;
}

export const XR_BODY = {
  /** a nominal shoulder width: the unit of the stroke positions (stroke.ts) */
  shoulderWidthM: 0.38,
  /** the neck pivot in head-local coordinates (below and behind the eyes) */
  neckLocal: { x: 0, y: -0.18, z: 0.1 } as Vec3,
  /** hips this far below the neck pivot (a seated or standing torso) */
  hipsBelowNeckM: 0.5,
  /** the hip estimate follows with this time constant, ms */
  hipSmoothMs: 2000,
  /** the head centre in head-local coordinates (behind the eyes) */
  headCentreLocal: { x: 0, y: 0.02, z: 0.09 } as Vec3,
  /** the mouth in head-local coordinates (below the eyes) */
  mouthLocal: { x: 0, y: -0.075, z: 0 } as Vec3,
  /** hand_raised: a wrist at least this far above eye height */
  handRaisedAboveEyesM: 0.05,
  /** arms_up: both wrists at least this far above eye height (the head top is ~0.12 m up) */
  armsUpAboveEyesM: 0.25,
  /** hands_on_head: both palms within this of the head centre ... */
  headHandsNearM: 0.2,
  /** ... and not lower than this below eye height (not cheeks or chin) */
  headHandsBelowEyesM: 0.03,
  /** hands_together: palms (or wrists) within this of each other */
  handsTogetherM: 0.1,
  /** hands_together: palms at least this far below eye height (in front of the chest) */
  handsTogetherBelowEyesM: 0.1,
  /** hand_to_mouth: a fingertip this close to the mouth ... */
  mouthFingerM: 0.07,
  /** ... or the palm this close */
  mouthPalmM: 0.11,
  /** the nose tip in head-local coordinates */
  noseLocal: { x: 0, y: -0.045, z: -0.02 } as Vec3,
  /**
   * sniff: a fingertip this close to the nose tip. Includes the lips (about
   * 4 cm away), not the cheeks (about 6 cm) or the chin (about 7 cm)
   */
  noseFingerM: 0.055,
} as const;

/** What the viewer should change, in a headset. */
export const XR_HINTS = {
  hands: "Keep your hands where the headset can see them",
  bothHands: "Keep both hands where the headset can see them",
  head: "The headset lost track of your head",
  armsUp: "Raise both hands above your head",
  handsOnHead: "Put both hands on your head",
  handsTogether: "Bring your hands together",
  handsChest: "Hold your hands in front of your chest",
  notInVR: "Can't be checked with VR hand tracking",
} as const;

/** Actions the XR evidence judges; the rest are not checkable in a headset. */
export const XR_ACTIONS: readonly PromptAction[] = [
  "nod",
  "shake_head",
  "hand_raised",
  "hand_to_mouth",
  "sniff",
  "stroking",
  "hands_off",
  "arms_up",
  "hands_on_head",
  "hands_together",
];

export function xrCanJudge(action: PromptAction | undefined): boolean {
  return action !== undefined && XR_ACTIONS.includes(action);
}

export const isXRPoseAction = (a: PromptAction | undefined): a is XRPoseAction =>
  a === "arms_up" || a === "hands_on_head" || a === "hands_together";

const DEG = 180 / Math.PI;
const UP: Vec3 = { x: 0, y: 1, z: 0 };

/** a point given in head-local coordinates, in the reference space */
export function headPoint(head: XRHeadPose, local: Vec3): Vec3 {
  return add(head.position, rotate(head.orientation, local));
}

/** Head yaw (left positive) and pitch (up positive), degrees. */
export function headAngles(q: Quat): { yaw: number; pitch: number; roll: number } {
  const f = rotate(q, { x: 0, y: 0, z: -1 });
  const r = rotate(q, { x: 1, y: 0, z: 0 });
  const yaw = Math.atan2(-f.x, -f.z) * DEG;
  const pitch = Math.asin(Math.max(-1, Math.min(1, f.y))) * DEG;
  // roll: the head's right axis against the horizontal (right ear up positive)
  const roll = Math.asin(Math.max(-1, Math.min(1, r.y))) * DEG;
  return { yaw, pitch, roll };
}

/**
 * The body's horizontal forward from the head: the forward axis' horizontal
 * part, plus the up axis' while looking down (or minus it looking up), so it
 * stays defined when the head points straight at the lap.
 */
export function bodyForward(q: Quat): Vec3 | undefined {
  const f = rotate(q, { x: 0, y: 0, z: -1 });
  const u = rotate(q, UP);
  const k = f.y < 0 ? 1 : -1;
  return normalize({ x: f.x + k * u.x, y: 0, z: f.z + k * u.z });
}

/** the hips under the neck pivot (unsmoothed) */
export function hipEstimate(head: XRHeadPose): Vec3 {
  const neck = headPoint(head, XR_BODY.neckLocal);
  return { x: neck.x, y: neck.y - XR_BODY.hipsBelowNeckM, z: neck.z };
}

/**
 * A point body-relative like stroke.ts's wristRel: origin at the hips, unit
 * the nominal shoulder width, x to the body's right, y DOWN.
 */
export function bodyRel(point: Vec3, hips: Vec3, forward: Vec3): { x: number; y: number } {
  const right = normalize(cross(forward, UP)) ?? { x: 1, y: 0, z: 0 };
  const d = sub(point, hips);
  return { x: dot(d, right) / XR_BODY.shoulderWidthM, y: -d.y / XR_BODY.shoulderWidthM };
}

const dist = (a: Vec3, b: Vec3) => length(sub(a, b));
const palmOf = (h: XRHandJoints | undefined): Vec3 | undefined => h?.palm ?? h?.wrist;

/** a hand at or above `aboveM` over eye height (wrist, else palm) */
function handHigh(head: XRHeadPose, h: XRHandJoints | undefined, aboveM: number): boolean | undefined {
  const p = h?.wrist ?? h?.palm;
  return p === undefined ? undefined : p.y - head.position.y >= aboveM;
}

/** Is a hand raised (a wrist above eye height)? undefined without head or hands. */
export function xrHandRaised(s: XRBodySnapshot): boolean | undefined {
  if (!s.head) return undefined;
  const l = handHigh(s.head, s.left, XR_BODY.handRaisedAboveEyesM);
  const r = handHigh(s.head, s.right, XR_BODY.handRaisedAboveEyesM);
  if (l === undefined && r === undefined) return undefined;
  return l === true || r === true;
}

/** Is a hand at the mouth? undefined without head or hands. */
export function xrHandToMouth(s: XRBodySnapshot): boolean | undefined {
  if (!s.head) return undefined;
  const mouth = headPoint(s.head, XR_BODY.mouthLocal);
  let seen = false;
  for (const h of [s.left, s.right]) {
    if (!h) continue;
    for (const tip of [h.thumbTip, h.indexTip, h.middleTip]) {
      if (!tip) continue;
      seen = true;
      if (dist(tip, mouth) <= XR_BODY.mouthFingerM) return true;
    }
    const palm = palmOf(h);
    if (palm) {
      seen = true;
      if (dist(palm, mouth) <= XR_BODY.mouthPalmM) return true;
    }
  }
  return seen ? false : undefined;
}

/**
 * Is a fingertip at the nose? The palm doesn't count: with the fingers at the
 * nose it is about where it is with a hand at the chin. undefined without head
 * or fingertips.
 */
export function xrHandToNose(s: XRBodySnapshot): boolean | undefined {
  if (!s.head) return undefined;
  const nose = headPoint(s.head, XR_BODY.noseLocal);
  let seen = false;
  for (const h of [s.left, s.right]) {
    for (const tip of [h?.thumbTip, h?.indexTip, h?.middleTip]) {
      if (!tip) continue;
      seen = true;
      if (dist(tip, nose) <= XR_BODY.noseFingerM) return true;
    }
  }
  return seen ? false : undefined;
}

export interface XRPoseVerdict {
  state: "in" | "out" | "unknown";
  hint?: string;
}

/** arms_up / hands_on_head / hands_together from both hands and the head. */
export function assessXRPose(action: XRPoseAction, s: XRBodySnapshot): XRPoseVerdict {
  const B = XR_BODY;
  const H = XR_HINTS;
  if (!s.head) return { state: "unknown", hint: H.head };
  const head = s.head;
  const eyeY = head.position.y;
  const lp = palmOf(s.left);
  const rp = palmOf(s.right);
  if (!lp || !rp) return { state: "unknown", hint: H.bothHands };
  switch (action) {
    case "arms_up": {
      const ok = handHigh(head, s.left, B.armsUpAboveEyesM) && handHigh(head, s.right, B.armsUpAboveEyesM);
      return ok ? { state: "in" } : { state: "out", hint: H.armsUp };
    }
    case "hands_on_head": {
      const c = headPoint(head, B.headCentreLocal);
      const on = (p: Vec3) => dist(p, c) <= B.headHandsNearM && p.y >= eyeY - B.headHandsBelowEyesM;
      return on(lp) && on(rp) ? { state: "in" } : { state: "out", hint: H.handsOnHead };
    }
    case "hands_together": {
      const lw = s.left?.wrist;
      const rw = s.right?.wrist;
      const d = Math.min(dist(lp, rp), lw && rw ? dist(lw, rw) : Infinity);
      if (d > B.handsTogetherM) return { state: "out", hint: H.handsTogether };
      const low = (p: Vec3) => p.y <= eyeY - B.handsTogetherBelowEyesM;
      return low(lp) && low(rp) ? { state: "in" } : { state: "out", hint: H.handsChest };
    }
  }
}

// --- snapshots -> ViewerFrames ------------------------------------------------------

/** wrap to (-180, 180] */
const wrapDeg = (d: number) => {
  const w = ((((d + 180) % 360) + 360) % 360) - 180;
  return w === -180 ? 180 : w;
};

export interface XRFrameBuilder {
  /** a ViewerFrame for the action checks; reads the snapshot's t */
  push(s: XRBodySnapshot): ViewerFrame;
  reset(): void;
}

/**
 * Turns XR snapshots into ViewerFrames: head angles (yaw unwrapped), the
 * hand booleans, the XR pose verdicts and the body-relative wrists against a
 * smoothed hip estimate. A frame without a head pose has no face and no
 * person (the checks then count it as no evidence).
 */
export function createXRFrameBuilder(): XRFrameBuilder {
  let hips: Vec3 | undefined;
  let forward: Vec3 | undefined;
  let lastT: number | undefined;
  let rawYaw: number | undefined;
  let yaw = 0;

  return {
    push(s) {
      const frame: ViewerFrame = { t: s.t, facePresent: false, personPresent: false };
      const head = s.head;
      if (!head) {
        frame.xr = { poses: {}, hands: {}, hint: XR_HINTS.head };
        return frame;
      }
      frame.facePresent = true;
      frame.personPresent = true;

      const a = headAngles(head.orientation);
      yaw = rawYaw === undefined ? a.yaw : yaw + wrapDeg(a.yaw - rawYaw);
      rawYaw = a.yaw;
      frame.yaw = yaw;
      frame.pitch = a.pitch;
      frame.roll = a.roll;

      // the smoothed body frame
      const dt = lastT === undefined ? Infinity : Math.max(0, s.t - lastT);
      lastT = s.t;
      const k = Number.isFinite(dt) ? 1 - Math.exp(-dt / XR_BODY.hipSmoothMs) : 1;
      const hipNow = hipEstimate(head);
      hips = hips === undefined || k >= 1 ? hipNow : add(hips, scale(sub(hipNow, hips), k));
      const fNow = bodyForward(head.orientation);
      if (fNow) forward = forward === undefined || k >= 1 ? fNow : (normalize(add(forward, scale(sub(fNow, forward), k))) ?? fNow);

      const raised = xrHandRaised(s);
      if (raised !== undefined) frame.handRaised = raised;
      const mouth = xrHandToMouth(s);
      if (mouth !== undefined) frame.handToMouth = mouth;
      const nose = xrHandToNose(s);
      if (nose !== undefined) frame.handToNose = nose;

      const hands: { left?: { x: number; y: number }; right?: { x: number; y: number } } = {};
      if (forward) {
        if (s.left?.wrist) hands.left = bodyRel(s.left.wrist, hips, forward);
        if (s.right?.wrist) hands.right = bodyRel(s.right.wrist, hips, forward);
      }
      frame.xr = {
        poses: {
          arms_up: assessXRPose("arms_up", s),
          hands_on_head: assessXRPose("hands_on_head", s),
          hands_together: assessXRPose("hands_together", s),
        },
        hands,
      };
      if (!hands.left && !hands.right) frame.xr.hint = XR_HINTS.hands;
      return frame;
    },
    reset() {
      hips = forward = lastT = rawYaw = undefined;
      yaw = 0;
    },
  };
}
