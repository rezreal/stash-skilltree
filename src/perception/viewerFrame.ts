// Mapping MediaPipe results of the VIEWER (webcam) to ViewerFrames. Pure: the
// stateful part (motion needs the previous frame) lives in a small mapper
// object without any browser dependency.

import { POSE } from "../prompts/types.ts";
import type { NormPoint, ViewerFrame } from "../prompts/types.ts";
import { headPoseFromMatrix } from "./headPose.ts";
import { toNormPoints } from "./personFrame.ts";
import type { LandmarkLike } from "./personFrame.ts";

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
 * `margin` (default 0.1) of the frame height. y grows downwards.
 */
export function handRaised(pose: readonly NormPoint[] | undefined, opts: HandRaisedOptions = {}): boolean {
  if (!pose) return false;
  const margin = opts.margin ?? 0.1;
  const sv = opts.shoulderVisibility ?? 0.5;
  const wv = opts.wristVisibility ?? 0.3;
  const sides: [number, number][] = [
    [POSE.leftShoulder, POSE.leftWrist],
    [POSE.rightShoulder, POSE.rightWrist],
  ];
  return sides.some(([s, w]) => {
    const sh = pose[s];
    const wr = pose[w];
    return visible(sh, sv) && visible(wr, wv) && sh.y - wr.y > margin;
  });
}

export const HAND_TO_MOUTH = {
  /** a fingertip (pinky, index, thumb) this close to the mouth, in shoulder widths */
  fingerReach: 0.3,
  /** or the wrist this close (a cupped hand or palm at the lips), in shoulder widths */
  wristReach: 0.45,
  /** visibility hand points and the mouth need */
  minVisibility: 0.3,
  /** visibility the shoulders need for the scale */
  shoulderVisibility: 0.5,
} as const;

/**
 * Is a hand at the mouth? Distances are measured in shoulder widths, with x
 * scaled by the frame aspect so they mean the same horizontally and
 * vertically. The mouth is the midpoint of the mouth corners, or the nose
 * when they're hidden (a hand in front of the mouth often hides them).
 * undefined when the shoulders or the mouth can't be seen, or no hand point
 * is visible: neither yes nor no.
 */
export function handToMouth(pose: readonly NormPoint[] | undefined, aspect = 4 / 3): boolean | undefined {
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
  if (visible(ml, H.minVisibility) && visible(mr, H.minVisibility)) mouth = { x: (ml.x + mr.x) / 2, y: (ml.y + mr.y) / 2 };
  else if (visible(nose, H.minVisibility)) mouth = nose;
  else return undefined;
  const fingers = [POSE.leftPinky, POSE.rightPinky, POSE.leftIndex, POSE.rightIndex, POSE.leftThumb, POSE.rightThumb];
  const wrists = [POSE.leftWrist, POSE.rightWrist];
  let seen = false;
  for (const [points, reach] of [
    [fingers, H.fingerReach],
    [wrists, H.wristReach],
  ] as const) {
    for (const i of points) {
      const p = pose[i];
      if (!visible(p, H.minVisibility)) continue;
      seen = true;
      if (dist(p, mouth) <= reach * sw) return true;
    }
  }
  return seen ? false : undefined;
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

/** What the viewer analyzer got from MediaPipe for one webcam frame. */
export interface ViewerResults {
  /** FaceLandmarkerResult.faceLandmarks (first face is used) */
  faces?: readonly (readonly LandmarkLike[])[];
  /** FaceLandmarkerResult.faceBlendshapes */
  blendshapes?: readonly BlendshapesLike[];
  /** FaceLandmarkerResult.facialTransformationMatrixes */
  matrices?: readonly { data: ArrayLike<number> }[];
  /** PoseLandmarkerResult.landmarks (first pose is used) */
  poses?: readonly (readonly LandmarkLike[])[];
  /** HandLandmarkerResult.landmarks, when the hand model ran for this frame */
  hands?: readonly (readonly LandmarkLike[])[];
  /** webcam frame width / height */
  aspect?: number;
}

export interface ViewerFrameMapper {
  map(t: number, r: ViewerResults): ViewerFrame;
  reset(): void;
}

/**
 * Turns per-frame results into ViewerFrames. motion compares with the previous
 * frame of the same kind: pose landmarks when a pose is visible, else the face
 * mesh; it is undefined on the first frame and after a switch of kind.
 */
export function createViewerFrameMapper(): ViewerFrameMapper {
  let prev: { kind: "pose" | "face"; points: NormPoint[] } | undefined;
  return {
    reset() {
      prev = undefined;
    },
    map(t, r) {
      const face = r.faces?.[0];
      const facePresent = !!face && face.length > 0;
      const poseLms = r.poses?.[0];
      const pose = poseLms && poseLms.length ? toNormPoints(poseLms, true) : undefined;
      const frame: ViewerFrame = {
        t,
        facePresent,
        personPresent: personPresent(facePresent, pose),
        handRaised: handRaised(pose),
      };
      if (pose) frame.pose = pose;
      if (r.hands) frame.hands = r.hands.filter((h) => h.length >= 21).map((h) => toNormPoints(h, false));
      if (r.aspect && Number.isFinite(r.aspect)) frame.aspect = r.aspect;
      const atMouth = handToMouth(pose, frame.aspect);
      if (atMouth !== undefined) frame.handToMouth = atMouth;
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
