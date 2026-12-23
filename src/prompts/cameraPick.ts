// Which of two webcams a check goes by. Positions from different cameras
// can't be mixed (a stroke would jump between two pictures), so a check runs
// once per camera and its answer comes from the one that sees what it needs
// more clearly. Pure.

import { isPoseAction } from "./posture.ts";
import { POSE } from "./types.ts";
import type { NormPoint, PromptAction, ViewerFrame } from "./types.ts";

/** ViewerFrame.camera: 0 the first (also when absent), 1 the second */
export type CameraId = 0 | 1;
export const cameraOf = (f: ViewerFrame): CameraId => f.camera ?? 0;

export const CAMERA_PICK = {
  /** the clearness follows with this time constant, ms */
  smoothMs: 500,
  /** the other camera takes over when it is this much clearer ... */
  margin: 0.12,
  /** ... and the last change is this long ago, ms */
  dwellMs: 1000,
  /** a camera that sees this little is left at once */
  blind: 0.05,
  /** without a frame for this long a camera is out, ms (the idle rate is 1 Hz) */
  staleMs: 1500,
} as const;

export interface CameraPicker {
  /** how clearly (0..1) a camera sees what is needed on this frame */
  push(camera: CameraId, t: number, clear: number): void;
  readonly active: CameraId;
  /** frames came from both cameras */
  readonly both: boolean;
  reset(): void;
}

export function createCameraPicker(): CameraPicker {
  let seen: Partial<Record<CameraId, { t: number; clear: number }>> = {};
  let active: CameraId | undefined;
  let since = -Infinity;
  return {
    push(camera, t, clear) {
      const c = seen[camera];
      if (!c || t - c.t > CAMERA_PICK.staleMs) seen[camera] = { t, clear };
      else {
        c.clear += (1 - Math.exp(-Math.max(0, t - c.t) / CAMERA_PICK.smoothMs)) * (clear - c.clear);
        c.t = t;
      }
      if (active === undefined) {
        active = camera;
        return;
      }
      const other: CameraId = active === 0 ? 1 : 0;
      const a = seen[active];
      const o = seen[other];
      if (!o || t - o.t > CAMERA_PICK.staleMs) return;
      const gone = !a || t - a.t > CAMERA_PICK.staleMs;
      const clearer = !!a && o.clear > a.clear + CAMERA_PICK.margin && (a.clear < CAMERA_PICK.blind || t - since >= CAMERA_PICK.dwellMs);
      if (gone || clearer) {
        active = other;
        since = t;
      }
    },
    get active() {
      return active ?? 0;
    },
    get both() {
      return seen[0] !== undefined && seen[1] !== undefined;
    },
    reset() {
      seen = {};
      active = undefined;
      since = -Infinity;
    },
  };
}

const UPPER = [POSE.nose, POSE.leftShoulder, POSE.rightShoulder, POSE.leftWrist, POSE.rightWrist];
const STROKE_PARTS = [POSE.leftShoulder, POSE.rightShoulder, POSE.leftHip, POSE.rightHip, POSE.leftWrist, POSE.rightWrist];
const WHOLE = [...STROKE_PARTS, POSE.leftKnee, POSE.rightKnee, POSE.leftAnkle, POSE.rightAnkle];

/** these ask for something towards or away from the camera: the first one, which faces the viewer */
const FIRST_CAMERA: readonly PromptAction[] = ["turn_around", "lean_in", "head_down", "palms", "drink", "kiss_screen"];
const FACE: readonly PromptAction[] = ["nod", "shake_head", "eyes_closed", "eyes_open", "still", "mouth_open", "mouth_closed", "blink", "no_blink", "smile", "kiss_screen"];
/** besides the body poses; hand_raised only counts with a face */
const BODY_ONLY: readonly PromptAction[] = ["stroking", "hands_off", "edge", "hand_to_mouth", "sniff", "fist", "slap_face", "hand_on_throat"];
const UPPER_ACTIONS: readonly PromptAction[] = ["hand_raised", "hand_to_mouth", "sniff", "fist", "salute", "arms_up", "hands_on_head", "hands_together", "slap_face", "hand_on_throat", "hug_self"];

/** which of the webcam's models the action's check (and its choice of camera) goes by */
export function modelsFor(action: PromptAction | undefined): { face: boolean; pose: boolean } {
  // still compares the body when there is one, else the face
  if (action !== undefined && action !== "still" && FACE.includes(action)) return { face: true, pose: false };
  if (isPoseAction(action) || BODY_ONLY.includes(action!)) return { face: false, pose: true };
  return { face: true, pose: true };
}

/** mean visibility of these pose points */
function visibility(pose: readonly NormPoint[] | undefined, parts: readonly number[]): number {
  if (!pose) return 0;
  return parts.reduce((sum, i) => sum + (pose[i] ? (pose[i].visibility ?? 1) : 0), 0) / parts.length;
}

/** a face looking at the camera is clearest */
export function faceClear(f: ViewerFrame): number {
  if (!f.facePresent) return 0;
  return 1 - 0.8 * Math.min(1, Math.abs(f.yaw ?? 0) / 60);
}

export const strokeClear = (f: ViewerFrame): number => visibility(f.pose, STROKE_PARTS);

/** how clearly a frame shows what the action needs, 0..1 */
export function clearFor(action: PromptAction | undefined, f: ViewerFrame): number {
  if (action === undefined) return 0;
  if (FIRST_CAMERA.includes(action)) return cameraOf(f) === 0 ? 1 : 0;
  if (FACE.includes(action)) return faceClear(f);
  if (action === "stroking" || action === "hands_off") return strokeClear(f);
  return visibility(f.pose, UPPER_ACTIONS.includes(action) ? UPPER : WHOLE);
}
