// Mapping MediaPipe results of the VIEWER (webcam) to ViewerFrames. Pure: the
// stateful part (motion needs the previous frame) lives in a small mapper
// object without any browser dependency.

import { ACTION_THRESHOLDS } from "../prompts/actionCheck.ts";
import { POSE } from "../prompts/types.ts";
import type { HeadPlace, NormPoint, Point3, ViewerFrame } from "../prompts/types.ts";
import { GESTURE_ZONES, cheekHands, handToThroatReach, locateHead } from "./gestureZones.ts";
import { headPoseFromMatrix } from "./headPose.ts";
import { toNormPoints } from "./personFrame.ts";
import type { LandmarkLike } from "./personFrame.ts";
import { createHandsSteadier, createPointSteadier } from "./steady.ts";

/** Structural subset of MediaPipe's Classifications / Category. */
export interface BlendshapesLike {
  categories: readonly { categoryName: string; score: number }[];
}

/** Score of a named blendshape (e.g. "eyeBlinkLeft"), undefined when absent. */
export function blendshapeScore(shapes: BlendshapesLike | undefined, name: string): number | undefined {
  const c = shapes?.categories.find((k) => k.categoryName === name);
  return c ? c.score : undefined;
}

function visible(p: NormPoint | undefined, min: number): p is NormPoint {
  return !!p && (p.visibility === undefined || p.visibility >= min);
}

export interface HandRaisedOptions {
  /** how far (normalized frame height) the wrist must be above its shoulder */
  margin?: number;
  /** visibility the shoulder needs (default 0.5) */
  shoulderVisibility?: number;
  /** visibility the wrist needs; lower, a raised wrist is often at the frame edge (default 0.3) */
  wristVisibility?: number;
}

/**
 * True when a wrist is above the shoulder on the same side by more than
 * `margin` (default ACTION_THRESHOLDS.handRaisedMargin) of the frame height.
 */
export function handRaised(pose: readonly NormPoint[] | undefined, opts: HandRaisedOptions = {}): boolean {
  const height = handRaise(pose, opts);
  return height !== undefined && height > (opts.margin ?? ACTION_THRESHOLDS.handRaisedMargin);
}

/**
 * How far the higher wrist is above the shoulder on its side, in frame
 * heights (negative: below; y grows downwards). undefined while no side has
 * both in view.
 */
export function handRaise(pose: readonly NormPoint[] | undefined, opts: HandRaisedOptions = {}): number | undefined {
  if (!pose) return undefined;
  const sv = opts.shoulderVisibility ?? 0.5;
  const wv = opts.wristVisibility ?? 0.3;
  const sides: [number, number][] = [
    [POSE.leftShoulder, POSE.leftWrist],
    [POSE.rightShoulder, POSE.rightWrist],
  ];
  let best: number | undefined;
  for (const [s, w] of sides) {
    const sh = pose[s];
    const wr = pose[w];
    if (!visible(sh, sv) || !visible(wr, wv)) continue;
    const height = sh.y - wr.y;
    if (best === undefined || height > best) best = height;
  }
  return best;
}

export const HAND_TO_MOUTH = {
  /** a fingertip (pinky, index, thumb) this close to the mouth, in shoulder widths */
  fingerReach: 0.3,
  /** or the wrist this close (a cupped hand or palm at the lips), in shoulder widths */
  wristReach: 0.45,
  /**
   * both reach this much further down the face, in shoulder widths (about
   * 8 cm): the pose model's finger points are the knuckles, and a hand at the
   * lips has those below the chin
   */
  below: 0.2,
  /** visibility hand points and the mouth need */
  minVisibility: 0.3,
  /** visibility the shoulders need for the scale */
  shoulderVisibility: 0.5,
} as const;

/**
 * Is a hand at the mouth? Distances are measured in shoulder widths, with x
 * scaled by the frame aspect so they mean the same horizontally and
 * vertically, from the line between the mouth and HAND_TO_MOUTH.below it, along
 * the face's own "down". The mouth is the midpoint of the mouth corners, or a
 * bit below the nose when they're hidden (a hand in front often hides them).
 * undefined when the shoulders or the mouth can't be seen, or no hand point
 * is visible: neither yes nor no.
 */
export function handToMouth(pose: readonly NormPoint[] | undefined, aspect = 4 / 3): boolean | undefined {
  const reach = handToMouthReach(pose, aspect);
  return reach === undefined ? undefined : reach <= 1;
}

/** handToMouth's measure: the nearest hand point's distance to the mouth (or the line below it), in shares of its reach (at most 1 = at the mouth). */
export function handToMouthReach(pose: readonly NormPoint[] | undefined, aspect = 4 / 3): number | undefined {
  if (!pose) return undefined;
  const H = HAND_TO_MOUTH;
  const ls = pose[POSE.leftShoulder];
  const rs = pose[POSE.rightShoulder];
  if (!visible(ls, H.shoulderVisibility) || !visible(rs, H.shoulderVisibility)) return undefined;
  const dist = (a: NormPoint, b: NormPoint) => Math.hypot((a.x - b.x) * aspect, a.y - b.y);
  const sw = dist(ls, rs);
  if (!(sw > 0)) return undefined;
  const ml = pose[POSE.mouthLeft];
  const mr = pose[POSE.mouthRight];
  const nose = pose[POSE.nose];
  let mouth: NormPoint;
  /** the face's "down", in frame heights */
  let down = { x: 0, y: 1 };
  if (visible(ml, H.minVisibility) && visible(mr, H.minVisibility)) {
    mouth = { x: (ml.x + mr.x) / 2, y: (ml.y + mr.y) / 2 };
    if (visible(nose, H.minVisibility)) {
      const d = dist(nose, mouth);
      // shorter: the face points up or down at the camera and the direction is noise
      if (d >= (HAND_TO_NOSE.noseToMouthMin / 2) * sw) down = { x: ((mouth.x - nose.x) * aspect) / d, y: (mouth.y - nose.y) / d };
    }
  } else if (visible(nose, H.minVisibility)) mouth = { x: nose.x, y: nose.y + HAND_TO_NOSE.noseToMouth * sw };
  else return undefined;
  /** distance to the line from the mouth down */
  const toMouth = (p: NormPoint): number => {
    const x = (p.x - mouth.x) * aspect;
    const y = p.y - mouth.y;
    const along = Math.min(H.below * sw, Math.max(0, x * down.x + y * down.y));
    return Math.hypot(x - along * down.x, y - along * down.y);
  };
  const fingers = [POSE.leftPinky, POSE.rightPinky, POSE.leftIndex, POSE.rightIndex, POSE.leftThumb, POSE.rightThumb];
  const wrists = [POSE.leftWrist, POSE.rightWrist];
  let best: number | undefined;
  for (const [points, reach] of [
    [fingers, H.fingerReach],
    [wrists, H.wristReach],
  ] as const) {
    for (const i of points) {
      const p = pose[i];
      if (!visible(p, H.minVisibility)) continue;
      const d = toMouth(p) / (reach * sw);
      if (best === undefined || d < best) best = d;
    }
  }
  return best;
}

/**
 * The zone around the nose that counts as "at the nose", in shoulder widths
 * (about 38 cm). Nose tip and lips are only about 0.1 apart. The pose model's
 * jitter is of that order, and its finger points sit nearer the knuckles than
 * the tips, so a hand at the nose often reads as one at the mouth. The two
 * can't be told apart reliably: the zone reaches down past the mouth, and
 * stops short of the chin (about 0.2 below the nose), the cheekbones and the
 * forehead (about 0.2 away).
 */
export const HAND_TO_NOSE = {
  /** to either side of the nose: a finger beside it, not a palm on the cheek */
  side: 0.16,
  /** above the nose tip: about eye height, not the forehead */
  above: 0.1,
  /** below the mouth: fingers around a small bottle under the nose, not a hand at the chin */
  belowMouth: 0.08,
  /** nose to mouth when the mouth is hidden, and the range a measured distance is kept in */
  noseToMouth: 0.1,
  noseToMouthMin: 0.08,
  noseToMouthMax: 0.16,
  /** eyes to nose tip, to place a nose the hand hides */
  eyesToNose: 0.12,
  /** pose finger points are knuckles: the fingertip is this share of wrist-to-knuckle further on */
  tipShare: 0.6,
  /** wrist to knuckle is at most this long; longer is a misplaced point */
  maxPalm: 0.45,
  /** a hand-model hand belongs to the pose hand whose wrist is this near */
  sameWrist: 0.5,
} as const;

/** fingertips of the hand model */
const HAND_TIPS = [4, 8, 12, 16, 20] as const;

/**
 * Is a hand at the nose? A fingertip inside the HAND_TO_NOSE zone, which
 * follows the head's tilt (nose to mouth). The tips come from the hand model
 * when it found that hand, else from the pose: its finger points, and the
 * index fingertip estimated beyond its knuckle. The wrist
 * doesn't count: at the nose it is as low as it is for fingers on the chin.
 * undefined when the shoulders, the nose (and the eyes in its place) or every
 * finger point can't be seen.
 */
export function handToNose(pose: readonly NormPoint[] | undefined, aspect = 4 / 3, hands?: Hands): boolean | undefined {
  const reach = handToNoseReach(pose, aspect, hands);
  return reach === undefined ? undefined : reach <= 1;
}

type Hands = readonly (readonly NormPoint[])[];

/** handToNose's measure: the nearest fingertip's distance, 1 = the edge of the HAND_TO_NOSE zone. */
export function handToNoseReach(pose: readonly NormPoint[] | undefined, aspect = 4 / 3, hands: Hands = []): number | undefined {
  if (!pose) return undefined;
  const { minVisibility, shoulderVisibility } = HAND_TO_MOUTH;
  const N = HAND_TO_NOSE;
  const ls = pose[POSE.leftShoulder];
  const rs = pose[POSE.rightShoulder];
  if (!visible(ls, shoulderVisibility) || !visible(rs, shoulderVisibility)) return undefined;
  const sw = Math.hypot((ls.x - rs.x) * aspect, ls.y - rs.y);
  if (!(sw > 0)) return undefined;
  /** a point in shoulder widths; the midpoint of a pair when both are visible */
  const at = (p: NormPoint) => ({ x: (p.x * aspect) / sw, y: p.y / sw });
  const mid = (i: number, j: number) => {
    const a = pose[i];
    const b = pose[j];
    return visible(a, minVisibility) && visible(b, minVisibility) ? at({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }) : undefined;
  };
  const noseSeen = pose[POSE.nose];
  const eyes = mid(POSE.leftEye, POSE.rightEye);
  let nose: { x: number; y: number };
  if (visible(noseSeen, minVisibility)) nose = at(noseSeen);
  else if (eyes) nose = { x: eyes.x, y: eyes.y + N.eyesToNose };
  else return undefined;

  // the face's own "down", so a tilted head tilts the zone
  let down = { x: 0, y: 1 };
  let toMouth: number = N.noseToMouth;
  const mouth = visible(noseSeen, minVisibility) ? mid(POSE.mouthLeft, POSE.mouthRight) : undefined;
  if (mouth) {
    const d = Math.hypot(mouth.x - nose.x, mouth.y - nose.y);
    // shorter: the face points up or down at the camera and the direction is noise
    if (d >= N.noseToMouthMin / 2) down = { x: (mouth.x - nose.x) / d, y: (mouth.y - nose.y) / d };
    toMouth = Math.min(N.noseToMouthMax, Math.max(N.noseToMouthMin, d));
  }

  const tips = hands.flatMap((h) => HAND_TIPS.flatMap((i) => (h[i] ? [at(h[i])] : [])));
  for (const [w, index, pinky, thumb] of [
    [POSE.leftWrist, POSE.leftIndex, POSE.leftPinky, POSE.leftThumb],
    [POSE.rightWrist, POSE.rightIndex, POSE.rightPinky, POSE.rightThumb],
  ] as const) {
    const pw = pose[w];
    const wrist = visible(pw, minVisibility) ? at(pw) : undefined;
    if (wrist && hands.some((h) => h[0] && Math.hypot(at(h[0]).x - wrist.x, at(h[0]).y - wrist.y) <= N.sameWrist)) continue;
    for (const i of [index, pinky, thumb]) {
      const p = pose[i];
      if (!visible(p, minVisibility)) continue;
      const q = at(p);
      tips.push(q);
      if (i !== index || !wrist) continue;
      const x = q.x - wrist.x;
      const y = q.y - wrist.y;
      if (Math.hypot(x, y) <= N.maxPalm) tips.push({ x: q.x + N.tipShare * x, y: q.y + N.tipShare * y });
    }
  }

  let best: number | undefined;
  for (const q of tips) {
    const dx = q.x - nose.x;
    const dy = q.y - nose.y;
    const v = dx * down.x + dy * down.y;
    const u = dx * down.y - dy * down.x;
    // straight sides from the nose to the mouth, rounded above and below
    const over = v < 0 ? v / N.above : v > toMouth ? (v - toMouth) / N.belowMouth : 0;
    const d = Math.hypot(u / N.side, over);
    if (best === undefined || d < best) best = d;
  }
  return best;
}

/**
 * Mean Euclidean displacement (normalized units) over the landmarks present
 * and visible (>= minVisibility) in both frames. undefined when nothing is
 * comparable.
 */
export function meanDisplacement(
  prev: readonly NormPoint[] | undefined,
  cur: readonly NormPoint[] | undefined,
  minVisibility = 0.5,
): number | undefined {
  if (!prev || !cur) return undefined;
  const n = Math.min(prev.length, cur.length);
  let sum = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const a = prev[i];
    const b = cur[i];
    if (!visible(a, minVisibility) || !visible(b, minVisibility)) continue;
    sum += Math.hypot(b.x - a.x, b.y - a.y);
    count++;
  }
  return count ? sum / count : undefined;
}

/** Pose landmarks with visibility >= 0.5 needed to call a body "present". */
export const PRESENT_MIN_LANDMARKS = 8;
export const PRESENT_VISIBILITY = 0.5;

/** A face was found, or a pose with at least 8 landmarks at visibility >= 0.5. */
export function personPresent(facePresent: boolean, pose: readonly NormPoint[] | undefined): boolean {
  if (facePresent) return true;
  if (!pose) return false;
  let n = 0;
  for (const p of pose) if (visible(p, PRESENT_VISIBILITY) && p.visibility !== undefined) n++;
  return n >= PRESENT_MIN_LANDMARKS;
}

/** Width of a face mesh's bounding box in frame widths; undefined without points. */
export function faceSize(face: readonly LandmarkLike[] | undefined): number | undefined {
  if (!face || face.length === 0) return undefined;
  let lo = Infinity;
  let hi = -Infinity;
  for (const p of face) {
    if (!Number.isFinite(p.x)) continue;
    lo = Math.min(lo, p.x);
    hi = Math.max(hi, p.x);
  }
  return hi > lo ? hi - lo : undefined;
}

/** The lips' middle and half width, from the mouth corners of the face mesh; undefined without a mesh. */
export function lipsOf(face: readonly LandmarkLike[] | undefined): ViewerFrame["lips"] {
  const a = face?.[61];
  const b = face?.[291];
  if (!a || !b) return undefined;
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, half: Math.abs(a.x - b.x) / 2 };
}

/** What the viewer analyzer got from MediaPipe for one webcam frame; a model that didn't run leaves its fields out. */
export interface ViewerResults {
  /** FaceLandmarkerResult.faceLandmarks (first face is used) */
  faces?: readonly (readonly LandmarkLike[])[];
  /** FaceLandmarkerResult.faceBlendshapes */
  blendshapes?: readonly BlendshapesLike[];
  /** FaceLandmarkerResult.facialTransformationMatrixes */
  matrices?: readonly { data: ArrayLike<number> }[];
  /** PoseLandmarkerResult.landmarks (first pose is used) */
  poses?: readonly (readonly LandmarkLike[])[];
  /** PoseLandmarkerResult.worldLandmarks: the same body in metres */
  worldPoses?: readonly (readonly LandmarkLike[])[];
  /** HandLandmarkerResult.landmarks, when the hand model ran for this frame */
  hands?: readonly (readonly LandmarkLike[])[];
  /** webcam frame width / height */
  aspect?: number;
}

/** Steadies points in space with the filter for pictures: 1 m across is about 0.6 frame heights; depth wobbles about twice as much. */
function createWorldSteadier(): { push(t: number, points: readonly LandmarkLike[] | undefined, seen: readonly NormPoint[]): Point3[] | undefined; reset(): void } {
  const ACROSS = 0.6;
  const DEPTH = 0.3;
  const across = createPointSteadier();
  const depth = createPointSteadier();
  return {
    push(t, points, seen) {
      const a = across.push(t, points?.map((p) => ({ x: p.x * ACROSS, y: p.y * ACROSS })), 1);
      const d = depth.push(t, points?.map((p) => ({ x: (p.z ?? 0) * DEPTH, y: 0 })), 1);
      if (!a || !d) return undefined;
      return a.map((p, i) => ({ x: p.x / ACROSS, y: p.y / ACROSS, z: d[i]!.x / DEPTH, visibility: seen[i]?.visibility ?? 1 }));
    },
    reset() {
      across.reset();
      depth.reset();
    },
  };
}

export interface ViewerFrameMapper {
  map(t: number, r: ViewerResults): ViewerFrame;
  reset(): void;
}

/**
 * Turns per-frame results into ViewerFrames. motion compares with the previous
 * frame of the same kind: pose landmarks when a pose is visible, else the face
 * mesh; it is undefined on the first frame and after a switch of kind.
 * Pose and hand points are steadied first (steady.ts), so everything measured
 * on them is too.
 */
export function createViewerFrameMapper(): ViewerFrameMapper {
  let prev: { kind: "pose" | "face"; points: NormPoint[] } | undefined;
  let present = false;
  let head: { t: number; place: HeadPlace } | undefined;
  const steadyPose = createPointSteadier();
  const steadyHands = createHandsSteadier();
  const steadyWorld = createWorldSteadier();
  return {
    reset() {
      prev = undefined;
      present = false;
      head = undefined;
      steadyPose.reset();
      steadyHands.reset();
      steadyWorld.reset();
    },
    map(t, r) {
      const face = r.faces?.[0];
      const facePresent = !!face && face.length > 0;
      const poseLms = r.poses?.[0];
      const aspect = r.aspect && Number.isFinite(r.aspect) ? r.aspect : undefined;
      const pose = steadyPose.push(t, poseLms && poseLms.length ? toNormPoints(poseLms, true) : undefined, aspect);
      // nobody found, but only one model looked: as before
      if (personPresent(facePresent, pose)) present = true;
      else if (r.faces && r.poses) present = false;
      const frame: ViewerFrame = {
        t,
        facePresent,
        personPresent: present,
        handRaised: handRaised(pose),
      };
      if (pose) {
        frame.pose = pose;
        const w = r.worldPoses?.[0];
        const world = steadyWorld.push(t, w?.length === pose.length ? w : undefined, pose);
        if (world) frame.world = world;
      }
      if (r.hands) frame.hands = steadyHands.push(t, r.hands.filter((h) => h.length >= 21).map((h) => toNormPoints(h, false)), aspect);
      if (aspect !== undefined) frame.aspect = aspect;
      const raise = handRaise(pose);
      if (raise !== undefined) frame.handRaise = raise;
      const mouthReach = handToMouthReach(pose, frame.aspect);
      if (mouthReach !== undefined) {
        frame.handToMouth = mouthReach <= 1;
        frame.handToMouthReach = mouthReach;
      }
      const noseReach = handToNoseReach(pose, frame.aspect, frame.hands);
      if (noseReach !== undefined) {
        frame.handToNose = noseReach <= 1;
        frame.handToNoseReach = noseReach;
      }
      const place = locateHead(pose, frame.aspect);
      if (place) head = { t, place };
      else if (head && (t < head.t || t - head.t > GESTURE_ZONES.headMemoryMs)) head = undefined;
      if (head) {
        frame.head = head.place;
        const cheeks = cheekHands(pose, frame.hands ?? [], head.place);
        if (cheeks.length > 0) {
          frame.cheekHands = cheeks;
          frame.handToCheekReach = [Math.min(...cheeks.map((c) => c.at[0].reach)), Math.min(...cheeks.map((c) => c.at[1].reach))];
        }
        const throat = handToThroatReach(pose, frame.hands ?? [], head.place);
        if (throat !== undefined) frame.handToThroatReach = throat;
      }
      if (facePresent) {
        const shapes = r.blendshapes?.[0];
        const l = blendshapeScore(shapes, "eyeBlinkLeft");
        const rr = blendshapeScore(shapes, "eyeBlinkRight");
        if (l !== undefined) frame.eyeBlinkLeft = l;
        if (rr !== undefined) frame.eyeBlinkRight = rr;
        const jaw = blendshapeScore(shapes, "jawOpen");
        if (jaw !== undefined) frame.jawOpen = jaw;
        const sl = blendshapeScore(shapes, "mouthSmileLeft");
        const sr = blendshapeScore(shapes, "mouthSmileRight");
        if (sl !== undefined && sr !== undefined) frame.mouthSmile = (sl + sr) / 2;
        const pucker = blendshapeScore(shapes, "mouthPucker");
        if (pucker !== undefined) frame.mouthPucker = pucker;
        const lips = lipsOf(face);
        if (lips) frame.lips = lips;
        const size = faceSize(face);
        if (size !== undefined) frame.faceSize = size;
        const m = r.matrices?.[0];
        const hp = m ? headPoseFromMatrix(m.data) : undefined;
        if (hp) {
          frame.yaw = hp.yaw;
          frame.pitch = hp.pitch;
          frame.roll = hp.roll;
        }
      }

      let cur: typeof prev;
      if (pose && personPresent(false, pose)) cur = { kind: "pose", points: pose };
      else if (face && face.length) cur = { kind: "face", points: toNormPoints(face, false) };
      if (cur && prev && prev.kind === cur.kind) {
        const m = meanDisplacement(prev.points, cur.points);
        if (m !== undefined) frame.motion = m;
      }
      prev = cur;
      return frame;
    },
  };
}
