// Webcam action checks over ViewerFrame streams (t in ms). Pure, stateful.
//
// nod / shake_head: oscillation of pitch / yaw. A swing is counted when the
// angle moves at least `amplitude` degrees away from the last extreme in the
// opposite direction (hysteresis, so jitter never counts); a cycle is two
// consecutive swings (down-up or up-down) within maxCycleMs. In windows longer
// than LONG_WINDOW_SEC ("nod along with me") they score by share instead: the
// viewer counts as nodding while the last swing is at most noddingGapMs old,
// and passes with at least SUSTAINED_MIN_SHARE of the face time nodding and
// one full nod.
// eyes_closed / eyes_open / hand_raised / still / mouth_open / mouth_closed:
// continuous holds. Frames without a face don't count and don't reset, except
// for still (a face leaving the frame is movement).
// mouth_open / mouth_closed read the face's jawOpen blendshape; mouth_open
// holds for min(holdSec, mouthOpenMaxSec), mouth_closed ("keep it in your
// mouth") for the hold time.
// hand_to_mouth: a hand at the mouth per the viewer pose (viewerFrame.ts
// handToMouth), gated on the pose rather than the face, since the hand often
// hides the face; holds for min(holdSec, handToMouthMaxSec).
// sniff: a hand at the nose (viewerFrame.ts handToNose), gated on the pose like
// hand_to_mouth; holds for min(holdSec, sniffMaxSec). One hold is enough in a
// window of any length ("keep sniffing"). Only the gesture is judged: an
// empty hand passes.
// slap_face: a hand that was away from a cheek reaches it (viewerFrame.ts
// handToCheekReach) within slapMs and leaves it within slapStayMs, so a cheek
// or chin resting in the hand doesn't count, on the side it came from, so a hand
// passing by on its way elsewhere (into hug_self) doesn't either. Only the movement counts, not how
// hard: a light pat passes. spec.count (default 1) are needed. Gated on the pose.
// kiss_screen: pursed lips (mouthPucker) with the face close to the camera or
// clearly closer than before, for kissMs. Very close, the lips read badly and
// the face fills or leaves the picture: pursed lips count a moment longer, and
// a face lost while kissing or coming closer with pursed lips still counts.
// hand_on_throat: a hand at the throat (viewerFrame.ts handToThroatReach),
// gated on the pose; holds for min(holdSec, handOnThroatMaxSec).
// stroking / hands_off: a wrist stroking at the lap (stroke.ts, with the
// stroke-camera calibration from the options), or no stroking and both hands
// away from the crotch and the breasts; gated on the pose. While the lap (for
// hands_off: or a hand) isn't in view they are unknown with a framing hint.
// Body-pose actions (arms_up, hands_on_head, hands_together, hug_self, kneel, stand,
// lie_down, the yoga poses; see posture.ts) hold for min(holdSec, poseMaxSec) and are gated
// on the viewer pose, not the face (a face is often hidden when lying down);
// time where the needed landmarks are missing is neither pass nor fail.
// In windows longer than LONG_WINDOW_SEC a body pose, mouth_closed, still,
// stroking and hands_off are scored by share, like a long gaze window: passed iff at least
// SUSTAINED_MIN_SHARE of the evidence time was in it and at least the hold
// time of it (meditation-style "stay kneeling for the whole part", "hold it
// in your mouth", "hold still").
// Frames from WebXR hand tracking (ViewerFrame.xr, xrBody.ts) carry their
// own evidence: body poses read xr.poses (a pose not listed there is unknown,
// "can't be checked with VR hand tracking"), stroking / hands_off read the
// body-relative wrists in xr.hands with the XR calibration (options.xrStroke,
// a tracker of its own), the rest reads the same fields as a webcam frame.
// Body poses also report what is missing right now (posture.ts hints, e.g.
// "Sit back onto your heels"): a reason shows once it held POSE_HINT
// .showMs, and goes away once the pose has been held for .clearMs, so the
// banner doesn't flicker at a threshold. No hint after a short window has
// passed.
// live() reports the latest frame for the webcam test page: the verdict, the
// measured values with the limits they are held against, and what is missing.
// It never changes a result.

import { assessBody, bodyHandPoints, freshBody, handsApart3D, handToFace3D, spaceHands, wrongSide } from "./body3d.ts";
import { createHoldTracker, createShareTracker, isSustained, sharePercentText, SUSTAINED_MIN_SHARE } from "./hold.ts";
import { assessPosture, isPoseAction, POSTURE_HINTS } from "./posture.ts";
import { cameraOf, clearFor, createCameraPicker, type CameraId } from "./cameraPick.ts";
import { createStrokeTracker, FRAMING_HINTS, handAway, handPointsRel, handReach, HANDS_OFF, type HandsOffReach, type StrokeCalibration } from "./stroke.ts";
import type { PostureVerdict } from "./posture.ts";
import type { HoldState } from "./hold.ts";
import { XR_HINTS } from "./xrBody.ts";
import { POSE } from "./types.ts";
import type { CheckResult, NormPoint, PromptAction, PromptSpec, ViewerFrame, XRPoseAction } from "./types.ts";

export const ACTION_THRESHOLDS = {
  nodAmplitudeDeg: 8,
  shakeAmplitudeDeg: 10,
  /** a down-up (or left-right) cycle must take at most this long */
  maxCycleMs: 3000,
  /** angle changes this small keep refreshing the time of the current extreme */
  jitterDeg: 1,
  /** long nod / shake windows: still nodding while the last swing is at most this old (ms) */
  noddingGapMs: 2500,
  eyesClosedMin: 0.5,
  eyesClosedMaxSec: 1.5,
  eyesOpenMax: 0.3,
  /** blinks shorter than this don't break an eyes_open hold */
  blinkToleranceMs: 400,
  handRaisedSec: 0.5,
  /** hand_raised: a wrist more than this above its shoulder, frame heights (viewerFrame.ts) */
  handRaisedMargin: 0.1,
  /** detection flicker shorter than this doesn't break a hand_raised hold */
  handFlickerMs: 200,
  /** per-frame mean landmark motion (normalized units) counted as still */
  stillMotion: 0.005,
  /** body-pose actions hold for min(holdSec, this) */
  poseMaxSec: 1.5,
  /** pose detection flicker shorter than this doesn't break a body-pose hold */
  poseFlickerMs: 250,
  /** jawOpen at or above this is an open mouth */
  mouthOpenMin: 0.35,
  /** jawOpen at or below this is a closed mouth (lips together, cheeks may be full) */
  mouthClosedMax: 0.15,
  mouthOpenMaxSec: 1.5,
  /** a jawOpen flicker shorter than this doesn't break a mouth hold */
  mouthFlickerMs: 300,
  handToMouthMaxSec: 1,
  /** pose flicker shorter than this doesn't break a hand_to_mouth hold */
  handToMouthFlickerMs: 300,
  /** blink / no_blink: both eyeBlink scores at or above this are a closed eye (a blink) */
  blinkClosedMin: 0.5,
  /** blink: both at or below this are open again */
  blinkOpenMax: 0.35,
  /** no_blink: the face must be seen at least this share of the window */
  noBlinkMinFaceShare: 0.6,
  /** smile: mean mouthSmile at or above this; low, so a light smile counts */
  smileMin: 0.25,
  smileMaxSec: 1,
  /** head_down: pitch at or below this, degrees (nose down) */
  headDownPitchDeg: -15,
  headDownMaxSec: 1.5,
  /** lean_in: the face this many times its smallest size in the window ... */
  leanInGrowth: 1.25,
  /** ... or at least this wide (frame widths) */
  leanInMinSize: 0.5,
  leanInMaxSec: 1,
  /** fist: at least this many of the four fingers curled */
  fistMinCurled: 3,
  fistMaxSec: 1,
  turnAroundMaxSec: 1,
  /** drink: pitch at or above this, degrees: a slight tilt back is enough */
  drinkPitchDeg: 4,
  drinkMaxSec: 0.8,
  sniffMaxSec: 0.8,
  /** slap_face: a hand this far from the cheek (1 = the zone's edge, about 6 cm beyond it) is away ... */
  slapAway: 2,
  /** ... and must be at the cheek at most this much later, ms; at 15 pictures per second that is 4 of them */
  slapMs: 300,
  /** it stays there at most this long (longer: the head rests on it), ms */
  slapStayMs: 700,
  /** less far from it still counts as there; from slapAway on it has left ... */
  slapLeft: 1.5,
  /** ... on the side it came from: the cosine between coming and leaving is at least this (passing by is below 0) */
  slapBackCos: 0,
  /** ... or out of the picture this long, ms */
  slapLostMs: 200,
  /** slaps closer together than this are one, ms */
  slapGapMs: 120,
  /** kiss_screen: mouthPucker at or above this */
  kissPuckerMin: 0.5,
  /** the face this many times its smallest size in the window ... */
  kissGrowth: 1.2,
  /** ... or at least this wide (frame widths) */
  kissMinSize: 0.35,
  kissMaxSec: 0.3,
  /** pursed lips count this long after they were last read, ms */
  kissPuckerMs: 600,
  /** a face lost during a kiss counts this long, ms; it must have grown this much by then */
  kissLostMs: 700,
  kissLostGrowth: 1.1,
  handOnThroatMaxSec: 0.8,
} as const;

/** What the viewer should change for the face and gesture actions. */
export const ACTION_HINTS = {
  showFist: "Show your hand to the camera",
  makeFist: "Clench your fist",
  turnAround: "Turn your back to the camera",
  showBack: "Step back so the camera sees your shoulders",
  headBack: "Tilt your head back",
  handToMouth: "Bring the drink to your mouth",
  handToNose: "Bring a hand to your nose",
  handToCheek: "Bring a hand to your cheek",
  offCheek: "Take your hand off your cheek again",
  purseLips: "Purse your lips",
  kissCloser: "Bring your lips to the screen",
  handToThroat: "Rest a hand on your throat",
  offCrotch: "Move your hands further away from your crotch",
  offBreasts: "Move your hands away from your breasts",
  stopStroking: "Stop stroking",
} as const;

/** What keeps a frame from being judged; only live() says these. */
export const LIVE_HINTS = {
  showFace: "Show your face to the camera",
  handToLap: "Bring your hand to your lap",
  handModel: "The hand model isn't running yet",
} as const;

/** actions a long window scores by share instead of by one hold (see the top) */
export function scoredByShare(action: PromptAction | undefined): boolean {
  return (
    isPoseAction(action) ||
    action === "mouth_closed" ||
    action === "still" ||
    action === "head_down" ||
    action === "turn_around" ||
    isStrokeAction(action) ||
    isHeadMotion(action)
  );
}

/** The action is a movement, over in a moment (a nod, a blink, a slap), not something held. */
export const isMovementAction = (action: PromptAction | undefined): boolean => isHeadMotion(action) || action === "blink" || action === "slap_face";

const isHeadMotion = (action: PromptAction | undefined): boolean => action === "nod" || action === "shake_head";

const isStrokeAction = (action: PromptAction | undefined): boolean => action === "stroking" || action === "hands_off";

export interface ActionCheckOptions {
  /** the viewer's stroke-camera calibration (stroking / hands_off) */
  stroke?: StrokeCalibration | undefined;
  /** the same for WebXR hand tracking (frames with ViewerFrame.xr) */
  xrStroke?: StrokeCalibration;
  stillMotion?: number;
  nodAmplitudeDeg?: number;
  shakeAmplitudeDeg?: number;
  maxCycleMs?: number;
}

/**
 * How a reading's number is meant: a 0..1 model score, degrees, a share of
 * the frame's size, stroke.ts's body unit, a reach (1 = as far as still counts) or
 * a plain count.
 */
export type ReadingUnit = "score" | "deg" | "frame" | "body" | "reach" | "count";

/** One measured value and the limit it is held against. */
export interface ActionReading {
  label: string;
  value: number;
  /** min: the value must reach the limit; max: it must stay at or below it */
  bound: "min" | "max";
  limit: number;
  unit: ReadingUnit;
  /** starts over at every turn of the movement: its peak is what counts */
  swing?: boolean;
}

/** What a check makes of the latest frame. */
export interface ActionLive {
  /** nod / shake_head: in while the last swing is recent */
  state: HoldState;
  readings: ActionReading[];
  /** what is missing right now, without the delay of CheckResult.hint */
  hint?: string;
  /** the current hold and how long it must last (ms); absent for movements */
  heldMs?: number;
  needMs?: number;
  /** the check can't pass any more (no_blink after a blink) */
  spent?: boolean;
  /** with two webcams: the one the check goes by */
  camera?: CameraId;
  /** decided by the 3D body combined from both webcams */
  combined?: boolean;
  /** slap_face: the cheek of the last slap, 0 on the left of the picture */
  cheek?: 0 | 1;
  /** stroking: strokes (there and back) per minute */
  strokesPerMin?: number;
}

export interface ActionCheck {
  readonly spec: PromptSpec;
  push(frame: ViewerFrame): void;
  result(): CheckResult;
  live(): ActionLive;
  reset(): void;
}

export const POSE_HINT = {
  /** a reason must hold this long before it shows, ms */
  showMs: 600,
  /** the hint goes away once the pose was held this long, ms */
  clearMs: 250,
} as const;

// --- pose hints -----------------------------------------------------------------

interface HintTracker {
  push(t: number, v: PostureVerdict): void;
  readonly hint: string | undefined;
  /** the latest verdict's reason, undelayed */
  readonly latest: string | undefined;
  reset(): void;
}

function createHintTracker(): HintTracker {
  let shown: string | undefined;
  let cand: string | undefined;
  let since = 0;
  return {
    push(t, v) {
      const next = v.state === "in" ? undefined : v.hint;
      if (next !== cand) {
        cand = next;
        since = t;
      }
      if (t - since >= (cand === undefined ? POSE_HINT.clearMs : POSE_HINT.showMs)) shown = cand;
    },
    get hint() {
      return shown;
    },
    get latest() {
      return cand;
    },
    reset() {
      shown = cand = undefined;
      since = 0;
    },
  };
}

// --- oscillation ---------------------------------------------------------------

interface Oscillation {
  push(t: number, v: number): void;
  readonly passed: boolean;
  readonly progress: number;
  readonly swings: number;
  /** time of the last swing (ms), undefined before the first */
  readonly lastSwingAt: number | undefined;
  /** size of the swing going on, or of the turn beginning (before the first swing: the range so far) */
  readonly travel: number;
  reset(): void;
}

function createOscillation(amplitude: number, maxCycleMs: number, jitter: number): Oscillation {
  let dir: 0 | 1 | -1 = 0;
  let hi: { v: number; t: number } | undefined;
  let lo: { v: number; t: number } | undefined;
  /** running extreme in the current direction (dir 1: max, dir -1: min) */
  let ext = { v: 0, t: 0 };
  let lastSwingStart: number | undefined;
  let lastSwingAt: number | undefined;
  let swings = 0;
  let inCycle = 0;
  let passed = false;
  let partial = 0;
  let travel = 0;
  /** where the current swing began */
  let from = 0;

  function swing(startT: number, t: number): void {
    swings++;
    lastSwingAt = t;
    if (lastSwingStart !== undefined && t - lastSwingStart <= maxCycleMs) {
      passed = true;
      inCycle = 2;
    } else inCycle = 1;
    lastSwingStart = startT;
  }

  return {
    push(t, v) {
      if (!Number.isFinite(v) || !Number.isFinite(t)) return;
      if (dir === 0) {
        if (hi === undefined || v > hi.v) hi = { v, t };
        else if (hi.v - v <= jitter) hi.t = t;
        if (lo === undefined || v < lo.v) lo = { v, t };
        else if (v - lo.v <= jitter) lo.t = t;
        travel = hi.v - lo.v;
        partial = Math.min(1, travel / amplitude);
        if (hi.v - lo.v >= amplitude) {
          if (hi.t >= lo.t) {
            swing(lo.t, t);
            from = lo.v;
            dir = 1;
            ext = { ...hi };
          } else {
            swing(hi.t, t);
            from = hi.v;
            dir = -1;
            ext = { ...lo };
          }
          partial = 0;
        }
        return;
      }
      const away = dir === 1 ? ext.v - v : v - ext.v;
      // clearly moving on: the whole swing; else the way back so far
      travel = away < -jitter || away >= amplitude ? Math.abs(v - (away < 0 ? from : ext.v)) : Math.max(0, away);
      if (away < 0) ext = { v, t };
      else if (away <= jitter) ext.t = t;
      if (away >= amplitude) {
        swing(ext.t, t);
        from = ext.v;
        dir = dir === 1 ? -1 : 1;
        ext = { v, t };
        partial = 0;
      } else partial = Math.max(0, away) / amplitude;
      if (lastSwingStart !== undefined && t - lastSwingStart > maxCycleMs && !passed) inCycle = 0;
    },
    get passed() {
      return passed;
    },
    get progress() {
      return passed ? 1 : Math.min(0.99, (Math.min(inCycle, 1) + partial) / 2);
    },
    get swings() {
      return swings;
    },
    get lastSwingAt() {
      return lastSwingAt;
    },
    get travel() {
      return travel;
    },
    reset() {
      dir = 0;
      hi = undefined;
      lo = undefined;
      lastSwingStart = undefined;
      lastSwingAt = undefined;
      swings = inCycle = 0;
      passed = false;
      partial = travel = 0;
    },
  };
}

// --- checks --------------------------------------------------------------------

/**
 * The check for an action. With two webcams it runs once per camera and
 * answers from the one that sees what the action needs more clearly
 * (cameraPick.ts); with one it is that camera's check, unchanged.
 */
export function createActionCheck(spec: PromptSpec, opts?: ActionCheckOptions): ActionCheck {
  const first = createCameraCheck(spec, opts);
  let second: ActionCheck | undefined;
  const picker = createCameraPicker();
  /** passed on the camera it went by then; a later change of camera doesn't take it back */
  let won: ActionCheck | undefined;
  const active = () => won ?? (picker.active === 1 && second ? second : first);
  return {
    spec,
    push(f) {
      const camera = cameraOf(f);
      // the stroke calibration's place and size are the first camera's
      const check = camera === 0 ? first : (second ??= createCameraCheck(spec, { ...opts, stroke: undefined }));
      check.push(f);
      picker.push(camera, f.t, check.live().state === "unknown" ? 0 : clearFor(spec.action, f));
      if (!won && picker.both) {
        const r = active().result();
        if (r.passed && r.share === undefined) won = active();
      }
    },
    result: () => active().result(),
    live() {
      const r = active().live();
      return picker.both ? { ...r, camera: active() === second ? 1 : 0 } : r;
    },
    reset() {
      first.reset();
      second = won = undefined;
      picker.reset();
    },
  };
}

function createCameraCheck(spec: PromptSpec, opts?: ActionCheckOptions): ActionCheck {
  const T = ACTION_THRESHOLDS;
  const action = spec.action;

  if (action === "nod" || action === "shake_head") {
    const amp = action === "nod" ? (opts?.nodAmplitudeDeg ?? T.nodAmplitudeDeg) : (opts?.shakeAmplitudeDeg ?? T.shakeAmplitudeDeg);
    const osc = createOscillation(amp, opts?.maxCycleMs ?? T.maxCycleMs, T.jitterDeg);
    const label = action === "nod" ? "nod" : "head shake";
    const sustained = isSustained(spec);
    const share = createShareTracker({ maxDtMs: 250 });
    const gap = T.noddingGapMs;
    let state: HoldState = "unknown";
    return {
      spec,
      push(f) {
        state = "unknown";
        if (!f.facePresent) return;
        const v = action === "nod" ? f.pitch : f.yaw;
        if (v === undefined) return;
        osc.push(f.t, v);
        const last = osc.lastSwingAt;
        state = last !== undefined && f.t - last <= gap ? "in" : "out";
        share.push(f.t, state);
      },
      live() {
        if (state === "unknown") return { state, readings: [], hint: LIVE_HINTS.showFace };
        const label = action === "nod" ? "Up or down" : "Left or right";
        return { state, readings: [{ label, value: osc.travel, bound: "min", limit: amp, unit: "deg", swing: true }] };
      },
      result() {
        if (sustained) {
          const sh = share.share;
          const passed = osc.passed && sh !== undefined && sh >= SUSTAINED_MIN_SHARE;
          const r: CheckResult = {
            passed,
            progress: passed ? 1 : Math.min(0.99, (sh ?? 0) / SUSTAINED_MIN_SHARE),
            detail: `${action === "nod" ? "nodding" : "shaking"} ${sharePercentText(sh)}`,
          };
          if (sh !== undefined) r.share = sh;
          return r;
        }
        return {
          passed: osc.passed,
          progress: osc.progress,
          detail: osc.passed ? `${label} seen` : `${osc.swings} swing${osc.swings === 1 ? "" : "s"}`,
        };
      },
      reset() {
        osc.reset();
        share.reset();
        state = "unknown";
      },
    };
  }

  if (action === "blink" || action === "no_blink") return createBlinkCheck(spec, action);
  if (action === "slap_face") return createSlapCheck(spec);

  let needSec = spec.holdSec;
  let tolerance = 0;
  let classify: (f: ViewerFrame) => HoldState;
  /** the values classify held against its limits, for live() */
  let measure: (f: ViewerFrame) => (ActionReading | undefined)[] = () => [];
  let liveHint: (f: ViewerFrame) => string | undefined = () => hints?.latest;
  let hints: HintTracker | undefined;
  let absentResets = false;
  let speed: (t: number) => number | undefined = () => undefined;
  /** the 3D body decided the last frame */
  let combined = false;
  let label: string;
  const both = (f: ViewerFrame): [number, number] | undefined =>
    f.eyeBlinkLeft === undefined || f.eyeBlinkRight === undefined ? undefined : [f.eyeBlinkLeft, f.eyeBlinkRight];
  switch (action) {
    case "eyes_closed":
      needSec = Math.min(spec.holdSec, T.eyesClosedMaxSec);
      label = "eyes closed";
      classify = (f) => {
        const b = both(f);
        return b === undefined ? "unknown" : b[0] >= T.eyesClosedMin && b[1] >= T.eyesClosedMin ? "in" : "out";
      };
      measure = (f) => eyeReadings(f, "min", T.eyesClosedMin);
      break;
    case "eyes_open":
      tolerance = T.blinkToleranceMs;
      label = "eyes open";
      classify = (f) => {
        const b = both(f);
        return b === undefined ? "unknown" : b[0] <= T.eyesOpenMax && b[1] <= T.eyesOpenMax ? "in" : "out";
      };
      measure = (f) => eyeReadings(f, "max", T.eyesOpenMax);
      break;
    case "hand_raised":
      needSec = T.handRaisedSec;
      tolerance = T.handFlickerMs;
      label = "hand raised";
      classify = (f) => (f.handRaised === undefined ? "unknown" : f.handRaised ? "in" : "out");
      measure = (f) => [reading("Hand above shoulder", f.handRaise, "min", T.handRaisedMargin, "frame")];
      liveHint = (f) => (f.handRaise === undefined ? POSTURE_HINTS.showHands : undefined);
      break;
    case "still": {
      const limit = opts?.stillMotion ?? T.stillMotion;
      absentResets = true;
      label = "still";
      classify = (f) => (f.motion === undefined || !Number.isFinite(f.motion) ? "unknown" : f.motion <= limit ? "in" : "out");
      measure = (f) => [reading("Movement", f.motion, "max", limit, "frame")];
      break;
    }
    case "mouth_open":
      needSec = Math.min(spec.holdSec, T.mouthOpenMaxSec);
      tolerance = T.mouthFlickerMs;
      label = "mouth open";
      classify = (f) => (f.jawOpen === undefined ? "unknown" : f.jawOpen >= T.mouthOpenMin ? "in" : "out");
      measure = (f) => [reading("Mouth open", f.jawOpen, "min", T.mouthOpenMin, "score")];
      break;
    case "mouth_closed":
      tolerance = T.mouthFlickerMs;
      label = "mouth closed";
      classify = (f) => (f.jawOpen === undefined ? "unknown" : f.jawOpen <= T.mouthClosedMax ? "in" : "out");
      measure = (f) => [reading("Mouth open", f.jawOpen, "max", T.mouthClosedMax, "score")];
      break;
    case "hand_to_mouth":
      needSec = Math.min(spec.holdSec, T.handToMouthMaxSec);
      tolerance = T.handToMouthFlickerMs;
      label = "hand at mouth";
      classify = (f) => (f.handToMouth === undefined ? "unknown" : f.handToMouth ? "in" : "out");
      measure = (f) => [reading("Hand to mouth", f.handToMouthReach, "max", 1, "reach")];
      liveHint = (f) => (f.handToMouth === undefined ? POSTURE_HINTS.showHands : undefined);
      break;
    case "smile":
      needSec = Math.min(spec.holdSec, T.smileMaxSec);
      tolerance = T.mouthFlickerMs;
      label = "smile";
      classify = (f) => (f.mouthSmile === undefined ? "unknown" : f.mouthSmile >= T.smileMin ? "in" : "out");
      measure = (f) => [reading("Smile", f.mouthSmile, "min", T.smileMin, "score")];
      break;
    case "head_down":
      needSec = Math.min(spec.holdSec, T.headDownMaxSec);
      tolerance = T.mouthFlickerMs;
      label = "head down";
      classify = (f) => (f.pitch === undefined ? "unknown" : f.pitch <= T.headDownPitchDeg ? "in" : "out");
      measure = (f) => [reading("Head tilt", f.pitch, "max", T.headDownPitchDeg, "deg")];
      break;
    case "lean_in": {
      needSec = Math.min(spec.holdSec, T.leanInMaxSec);
      tolerance = T.mouthFlickerMs;
      label = "closer";
      let smallest = Infinity;
      classify = (f) => {
        const size = f.faceSize;
        if (size === undefined || !(size > 0)) return "unknown";
        smallest = Math.min(smallest, size);
        return size >= smallest * T.leanInGrowth || size >= T.leanInMinSize ? "in" : "out";
      };
      // either limit is enough: the lower one decides
      measure = (f) => [reading("Face width", f.faceSize, "min", Math.min(smallest * T.leanInGrowth, T.leanInMinSize), "frame")];
      break;
    }
    case "fist": {
      needSec = Math.min(spec.holdSec, T.fistMaxSec);
      tolerance = T.handToMouthFlickerMs;
      label = "fist";
      const tracker = createHintTracker();
      hints = tracker;
      classify = (f) => {
        if (f.hands === undefined) return "unknown";
        const v: PostureVerdict =
          f.hands.length === 0
            ? { state: "unknown", hint: ACTION_HINTS.showFist }
            : f.hands.some((h) => curledFingers(h) >= T.fistMinCurled)
              ? { state: "in" }
              : { state: "out", hint: ACTION_HINTS.makeFist };
        tracker.push(f.t, v);
        return v.state;
      };
      measure = (f) => [
        f.hands?.length ? reading("Fingers curled", Math.max(...f.hands.map(curledFingers)), "min", T.fistMinCurled, "count") : undefined,
      ];
      liveHint = (f) => (f.hands === undefined ? LIVE_HINTS.handModel : tracker.latest);
      break;
    }
    case "turn_around": {
      needSec = Math.min(spec.holdSec, T.turnAroundMaxSec);
      tolerance = T.poseFlickerMs;
      label = "turned around";
      const tracker = createHintTracker();
      hints = tracker;
      classify = (f) => {
        const v: PostureVerdict = f.facePresent
          ? { state: "out", hint: ACTION_HINTS.turnAround }
          : shouldersSeen(f)
            ? { state: "in" }
            : { state: "unknown", hint: ACTION_HINTS.showBack };
        tracker.push(f.t, v);
        return v.state;
      };
      break;
    }
    case "drink": {
      needSec = Math.min(spec.holdSec, T.drinkMaxSec);
      tolerance = T.handToMouthFlickerMs;
      label = "drinking";
      const tracker = createHintTracker();
      hints = tracker;
      classify = (f) => {
        let v: PostureVerdict;
        if (f.handToMouth === undefined) v = { state: "unknown", hint: POSTURE_HINTS.notInView };
        else if (!f.handToMouth) v = { state: "out", hint: ACTION_HINTS.handToMouth };
        else {
          // the cup often hides the face: without a head pose the hand alone counts
          const back = f.facePresent && f.pitch !== undefined ? f.pitch >= T.drinkPitchDeg : headTiltedBack(f);
          v = back === false ? { state: "out", hint: ACTION_HINTS.headBack } : { state: "in" };
        }
        tracker.push(f.t, v);
        return v.state;
      };
      measure = (f) => [
        reading("Hand to mouth", f.handToMouthReach, "max", 1, "reach"),
        f.facePresent ? reading("Head tilt", f.pitch, "min", T.drinkPitchDeg, "deg") : undefined,
      ];
      break;
    }
    case "sniff": {
      needSec = Math.min(spec.holdSec, T.sniffMaxSec);
      tolerance = T.handToMouthFlickerMs;
      label = "hand at nose";
      const tracker = createHintTracker();
      hints = tracker;
      classify = (f) => {
        const v: PostureVerdict =
          f.handToNose === undefined
            ? { state: "unknown", hint: f.xr ? (f.xr.hint ?? XR_HINTS.hands) : POSTURE_HINTS.notInView }
            : f.handToNose
              ? { state: "in" }
              : { state: "out", hint: ACTION_HINTS.handToNose };
        tracker.push(f.t, v);
        return v.state;
      };
      measure = (f) => [reading("Hand to nose", f.handToNoseReach, "max", 1, "reach")];
      break;
    }
    case "kiss_screen": {
      needSec = Math.min(spec.holdSec, T.kissMaxSec);
      tolerance = T.mouthFlickerMs;
      label = "kiss";
      const tracker = createHintTracker();
      hints = tracker;
      let smallest = Infinity;
      let puckerAt = -Infinity;
      /** the last frame with a face, and whether the kiss was on or coming */
      let face: { t: number; kissing: boolean } | undefined;
      const limit = () => Math.min(smallest * T.kissGrowth, T.kissMinSize);
      classify = (f) => {
        const size = f.faceSize;
        let v: PostureVerdict;
        if (!f.facePresent) {
          const lost = face?.kissing && f.t - face.t <= T.kissLostMs;
          v = lost ? { state: "in" } : { state: "unknown", hint: LIVE_HINTS.showFace };
        } else if (size === undefined || !(size > 0) || f.mouthPucker === undefined) v = { state: "unknown" };
        else {
          smallest = Math.min(smallest, size);
          if (f.mouthPucker >= T.kissPuckerMin) puckerAt = f.t;
          const pursed = f.t - puckerAt <= T.kissPuckerMs;
          const close = size >= limit();
          face = { t: f.t, kissing: pursed && (close || size >= smallest * T.kissLostGrowth) };
          v = pursed && close ? { state: "in" } : { state: "out", hint: pursed ? ACTION_HINTS.kissCloser : ACTION_HINTS.purseLips };
        }
        tracker.push(f.t, v);
        return v.state;
      };
      measure = (f) => [
        reading("Lips pursed", f.mouthPucker, "min", T.kissPuckerMin, "score"),
        reading("Face width", f.faceSize, "min", limit(), "frame"),
      ];
      break;
    }
    case "hand_on_throat": {
      needSec = Math.min(spec.holdSec, T.handOnThroatMaxSec);
      tolerance = T.handToMouthFlickerMs;
      label = "hand at throat";
      const tracker = createHintTracker();
      hints = tracker;
      classify = (f) => {
        const reach = f.handToThroatReach;
        const v: PostureVerdict =
          reach === undefined ? handNotSeen(f, ACTION_HINTS.handToThroat) : reach <= 1 ? { state: "in" } : { state: "out", hint: ACTION_HINTS.handToThroat };
        tracker.push(f.t, v);
        return v.state;
      };
      measure = (f) => [reading("Hand to throat", f.handToThroatReach, "max", 1, "reach")];
      break;
    }
    case "stroking":
    case "hands_off": {
      const camera = createStrokeTracker(opts?.stroke);
      let xrStroke: ReturnType<typeof createStrokeTracker> | undefined;
      const tracker = createHintTracker();
      hints = tracker;
      const off = action === "hands_off";
      let judged = camera;
      /** hands_off: the nearest hand, and whether both were away on the last frame */
      let near: HandsOffReach | undefined;
      let away = false;
      const judgeOff = (f: ViewerFrame, stroking: boolean): PostureVerdict => {
        const b = f.xr ? undefined : freshBody(f);
        const deep = b ? bodyHandPoints(b) : {};
        const points = f.xr ? { left: f.xr.hands.left && [f.xr.hands.left], right: f.xr.hands.right && [f.xr.hands.right] } : handPointsRel(f.pose, f.aspect);
        const reach = [inSpace(handReach(points.left), handReach(deep.left)), inSpace(handReach(points.right), handReach(deep.right))];
        const seen = reach.filter((r) => r !== undefined);
        near = seen.length ? { crotch: Math.min(...seen.map((r) => r.crotch)), breast: Math.min(...seen.map((r) => r.breast)) } : undefined;
        const share = away ? HANDS_OFF.stay : 1;
        away = false;
        if (near && !handAway(near, share)) {
          return { state: "out", hint: near.crotch < share * HANDS_OFF.crotch ? ACTION_HINTS.offCrotch : ACTION_HINTS.offBreasts };
        }
        if (stroking) return { state: "out", hint: ACTION_HINTS.stopStroking };
        // a hand out of the picture could be anywhere
        if (seen.length < 2) return { state: "unknown", hint: f.xr ? XR_HINTS.hands : FRAMING_HINTS.hands };
        away = true;
        return { state: "in" };
      };
      label = off ? "hands off" : "stroking";
      if (!off) speed = (t) => judged.ratePerMin(t);
      classify = (f) => {
        let stroke = camera;
        let s: ReturnType<typeof camera.push>;
        if (f.xr) {
          stroke = xrStroke ??= createStrokeTracker(opts?.xrStroke);
          s = stroke.pushRel(f.t, f.xr.hands, f.xr.hint ?? XR_HINTS.hands);
        } else s = camera.push(f.t, f.pose, f.aspect, spaceHands(f), f.hands);
        judged = stroke;
        combined = stroke.inSpace;
        near = undefined;
        const v: PostureVerdict = s === "unknown" ? { state: s, hint: stroke.hint ?? POSTURE_HINTS.notInView } : off ? judgeOff(f, s === "in") : { state: s };
        tracker.push(f.t, v);
        return v.state;
      };
      measure = () => {
        if (off) {
          return [reading("Hand to crotch", near?.crotch, "min", HANDS_OFF.crotch, "body"), reading("Hand to breast", near?.breast, "min", HANDS_OFF.breast, "body")];
        }
        const m = judged.measure;
        const r = m?.inZone ? reading("Hand movement", m.travel, "min", m.swing, "body") : undefined;
        return [r && { ...r, swing: true }];
      };
      liveHint = () => tracker.latest ?? (!off && judged.measure?.inZone === false ? LIVE_HINTS.handToLap : undefined);
      break;
    }
    default:
      if (isPoseAction(action)) {
        needSec = Math.min(spec.holdSec, T.poseMaxSec);
        tolerance = T.poseFlickerMs;
        label = action.replace(/_/g, " ");
        const tracker = createHintTracker();
        hints = tracker;
        const fromBothSides = (f: ViewerFrame): PostureVerdict => {
          const v = assessPosture(action, f.pose, f.aspect);
          const b = freshBody(f);
          if (!b) return v;
          if (wrongSide(v)) {
            const w = assessBody(action, b);
            combined = w !== undefined;
            return w ?? v;
          }
          if (action === "hands_together" && v.state === "in" && (handsApart3D(b) ?? 0) > 1) {
            combined = true;
            return { state: "out", hint: POSTURE_HINTS.handsTogether };
          }
          return v;
        };
        classify = (f) => {
          const v: PostureVerdict = f.xr
            ? (f.xr.poses[action as XRPoseAction] ?? { state: "unknown", hint: XR_HINTS.notInVR })
            : f.personPresent
              ? fromBothSides(f)
              : { state: "unknown", hint: POSTURE_HINTS.notInView };
          tracker.push(f.t, v);
          return v.state;
        };
      } else {
        label = "unknown action";
        classify = () => "unknown";
      }
  }
  const faceGated =
    !isPoseAction(action) &&
    action !== "hand_to_mouth" &&
    action !== "drink" &&
    action !== "sniff" &&
    action !== "kiss_screen" &&
    action !== "hand_on_throat" &&
    action !== "fist" &&
    action !== "turn_around" &&
    !isStrokeAction(action);
  const sustained = scoredByShare(action) && isSustained(spec);

  const hold = createHoldTracker({ needMs: Math.max(0.1, needSec) * 1000, toleranceMs: tolerance, maxDtMs: 250 });
  const share = createShareTracker({ maxDtMs: 250 });
  let last: { frame: ViewerFrame; state: HoldState; gated: boolean } | undefined;
  return {
    spec,
    push(frame) {
      combined = false;
      const f = atFace(frame);
      if (f !== frame) combined = action === "hand_to_mouth" || action === "drink" || action === "sniff";
      last = { frame: f, state: "unknown", gated: true };
      if (faceGated && !f.facePresent) {
        if (absentResets) {
          hold.breakRun();
          hold.cut();
        } else hold.push(f.t, "unknown");
        return;
      }
      const state = classify(f);
      last = { frame: f, state, gated: false };
      hold.push(f.t, state);
      share.push(f.t, state);
    },
    live() {
      const r: ActionLive = { state: last?.state ?? "unknown", readings: [], heldMs: hold.runMs, needMs: hold.needMs };
      if (combined) r.combined = true;
      if (last?.gated) r.hint = LIVE_HINTS.showFace;
      else if (last) {
        r.readings = measure(last.frame).filter((m): m is ActionReading => m !== undefined);
        const hint = liveHint(last.frame);
        if (hint !== undefined) r.hint = hint;
        const perMin = last.state === "in" ? speed(last.frame.t) : undefined;
        if (perMin !== undefined) r.strokesPerMin = perMin;
      }
      return r;
    },
    result() {
      if (sustained) {
        const sh = share.share;
        const passed = sh !== undefined && sh >= SUSTAINED_MIN_SHARE && share.onMs >= hold.needMs;
        const r: CheckResult = {
          passed,
          progress: passed ? 1 : Math.min(1, (sh ?? 0) / SUSTAINED_MIN_SHARE, share.onMs / hold.needMs),
          detail: `${label} ${sharePercentText(sh)}`,
        };
        if (sh !== undefined) r.share = sh;
        if (hints?.hint !== undefined) r.hint = hints.hint;
        return r;
      }
      const passed = hold.passed;
      const r: CheckResult = {
        passed,
        progress: passed ? 1 : Math.min(1, hold.bestMs / hold.needMs),
        detail: `${label} ${(hold.bestMs / 1000).toFixed(1)} of ${(hold.needMs / 1000).toFixed(1)} s`,
      };
      if (!passed && hints?.hint !== undefined) r.hint = hints.hint;
      return r;
    },
    reset() {
      hold.reset();
      share.reset();
      hints?.reset();
      last = undefined;
    },
  };
}

// --- the 3D body ------------------------------------------------------------------

/** a hand's distances in the picture are the least they can be; in space they may be more, with a margin for a misplaced depth */
function inSpace(flat: HandsOffReach | undefined, deep: HandsOffReach | undefined): HandsOffReach | undefined {
  if (!flat || !deep) return flat ?? deep;
  return { crotch: Math.max(flat.crotch, deep.crotch / 1.2), breast: Math.max(flat.breast, deep.breast / 1.2) };
}

/** a hand in line with the face but well in front of it isn't at it */
function atFace(f: ViewerFrame): ViewerFrame {
  if (!f.handToMouth && !f.handToNose) return f;
  const b = freshBody(f);
  const far = b && handToFace3D(b);
  if (far === undefined || far <= 1) return f;
  const out = { ...f };
  if (f.handToMouth) Object.assign(out, { handToMouth: false, handToMouthReach: Math.max(far, f.handToMouthReach ?? 0) });
  if (f.handToNose) Object.assign(out, { handToNose: false, handToNoseReach: Math.max(far, f.handToNoseReach ?? 0) });
  return out;
}

// --- readings for live() -----------------------------------------------------------

/** undefined when the frame doesn't have the value */
function reading(label: string, value: number | undefined, bound: "min" | "max", limit: number, unit: ReadingUnit): ActionReading | undefined {
  return value === undefined || !Number.isFinite(value) ? undefined : { label, value, bound, limit, unit };
}

/** how closed each eye is */
const eyeReadings = (f: ViewerFrame, bound: "min" | "max", limit: number): (ActionReading | undefined)[] => [
  reading("Left eye closed", f.eyeBlinkLeft, bound, limit, "score"),
  reading("Right eye closed", f.eyeBlinkRight, bound, limit, "score"),
];

// --- face and gesture helpers ------------------------------------------------------

/** Fingers (index..pinky) whose tip is closer to the wrist than their middle joint: curled into the palm. */
export function curledFingers(hand: readonly NormPoint[]): number {
  const wrist = hand[0];
  if (!wrist) return 0;
  const d = (p: NormPoint | undefined): number => (p ? Math.hypot(p.x - wrist.x, p.y - wrist.y) : NaN);
  let n = 0;
  // [tip, pip] of index, middle, ring, pinky (MediaPipe hand landmarks)
  for (const [tip, pip] of [
    [8, 6],
    [12, 10],
    [16, 14],
    [20, 18],
  ] as const) {
    if (d(hand[tip]) < d(hand[pip])) n++;
  }
  return n;
}

const SEEN = 0.5;
const seen = (p: NormPoint | undefined): p is NormPoint => !!p && (p.visibility === undefined || p.visibility >= SEEN);

/** both shoulders in the pose */
function shouldersSeen(f: ViewerFrame): boolean {
  return seen(f.pose?.[POSE.leftShoulder]) && seen(f.pose?.[POSE.rightShoulder]);
}

/** head tilted back per the pose: the nose above the ears; undefined when the pose can't tell */
function headTiltedBack(f: ViewerFrame): boolean | undefined {
  const p = f.pose;
  const nose = p?.[POSE.nose];
  const le = p?.[POSE.leftEar];
  const re = p?.[POSE.rightEar];
  const ls = p?.[POSE.leftShoulder];
  const rs = p?.[POSE.rightShoulder];
  if (!seen(nose) || !seen(ls) || !seen(rs)) return undefined;
  const ears = [le, re].filter(seen);
  if (ears.length === 0) return undefined;
  const earY = ears.reduce((a, e) => a + e.y, 0) / ears.length;
  const sw = Math.hypot(ls.x - rs.x, ls.y - rs.y);
  return sw > 0 ? earY - nose.y >= 0.02 * sw : undefined;
}

/** no hand in view: with the head seen, the hand is somewhere else; else nothing can be told */
const handNotSeen = (f: ViewerFrame, hint: string): PostureVerdict =>
  f.head ? { state: "out", hint } : { state: "unknown", hint: POSTURE_HINTS.notInView };

/** slap_face: at least spec.count (default 1) times a hand came quickly from away to a cheek and left it again (see the top). */
function createSlapCheck(spec: PromptSpec): ActionCheck {
  const T = ACTION_THRESHOLDS;
  const need = Math.max(1, spec.count ?? 1);
  type Cheek = {
    /** when a hand was last away; undefined: not since it came */
    away?: number | undefined;
    /** a hand came quickly: when, and when it was last seen there */
    came?: number | undefined;
    there?: number | undefined;
    /** where it came from (ViewerFrame.cheekHands) */
    from?: { x: number; y: number } | undefined;
  };
  /** each hand at each cheek: crossing hands must not be taken for one that came and went */
  const fresh = (): [Cheek, Cheek][] => [[{}, {}], [{}, {}]];
  let hands = fresh();
  let slaps = 0;
  let slapAt = -Infinity;
  let cheek: 0 | 1 | undefined;
  let last: ViewerFrame | undefined;
  const hints = createHintTracker();

  /** the hand left this cheek, to `to` when it is still seen */
  function left(c: Cheek, side: 0 | 1, t: number, to?: { x: number; y: number }): void {
    if (c.came === undefined) return;
    const quick = (c.there ?? c.came) - c.came <= T.slapStayMs;
    c.came = undefined;
    // both cheeks at once are one slap
    const from = c.from;
    const past = from && to && from.x * to.x + from.y * to.y < T.slapBackCos * Math.hypot(from.x, from.y) * Math.hypot(to.x, to.y);
    if (!quick || past || t - slapAt < T.slapGapMs) return;
    slaps++;
    slapAt = t;
    cheek = side;
  }

  return {
    spec,
    push(f) {
      last = f;
      const reach = f.handToCheekReach;
      // crossing hands: what each did before can't be told from here on
      if (f.cheekHands?.some((h) => h.mixed)) hands = fresh();
      for (const hand of [0, 1] as const) {
        const seen = f.cheekHands?.find((h) => h.hand === hand);
        for (const side of [0, 1] as const) {
          const c = hands[hand]![side];
          // a frame without the single hands: all of it is one hand's
          const r = seen?.at[side].reach ?? (f.cheekHands || hand === 1 ? undefined : reach?.[side]);
          if (r === undefined) {
            // out of the picture again; a shorter gap is a hand missed for a frame
            if (c.there !== undefined && f.t - c.there >= T.slapLostMs) left(c, side, f.t);
          } else if (r <= 1) {
            if (c.away !== undefined && f.t - c.away <= T.slapMs) c.came = f.t;
            c.away = undefined;
            c.there = f.t;
          } else {
            const at = seen?.at[side].from;
            // off it from slapLeft on; where to shows once it is away
            if (r < T.slapLeft) c.there = f.t;
            if (r >= T.slapAway) {
              left(c, side, f.t, at);
              c.away = f.t;
              c.from = at;
            }
          }
        }
      }
      const resting = hands.flat().some((c) => c.came !== undefined && f.t - c.came > T.slapStayMs);
      const hint = resting ? ACTION_HINTS.offCheek : ACTION_HINTS.handToCheek;
      hints.push(f.t, reach === undefined ? handNotSeen(f, hint) : { state: "out", hint });
    },
    live() {
      if (!last) return { state: "unknown", readings: [] };
      const reach = last.handToCheekReach;
      const r: ActionLive = { state: reach || last.head ? "out" : "unknown", readings: [] };
      const m = reach && reading("Hand to cheek", Math.min(...reach), "max", 1, "reach");
      if (m) r.readings.push(m);
      if (hints.latest !== undefined) r.hint = hints.latest;
      if (cheek !== undefined) r.cheek = cheek;
      return r;
    },
    result() {
      const passed = slaps >= need;
      const r: CheckResult = {
        passed,
        progress: passed ? 1 : slaps / need,
        detail: need === 1 ? (passed ? "slap seen" : "no slap yet") : `${slaps} of ${need} slaps`,
      };
      if (slaps === 0 && hints.hint !== undefined) r.hint = hints.hint;
      return r;
    },
    reset() {
      slaps = 0;
      slapAt = -Infinity;
      cheek = last = undefined;
      hands = fresh();
      hints.reset();
    },
  };
}

/**
 * blink: at least spec.count (default 1) blinks, a closure of both eyes
 * after they were open. no_blink: no blink at all, and the face seen for at
 * least noBlinkMinFaceShare of the window (else not enough evidence).
 */
function createBlinkCheck(spec: PromptSpec, action: "blink" | "no_blink"): ActionCheck {
  const T = ACTION_THRESHOLDS;
  const need = Math.max(1, spec.count ?? 1);
  const windowMs = Math.max(0, spec.end - spec.start) * 1000;
  let blinks = 0;
  let open = false;
  let faceMs = 0;
  let lastT: number | undefined;
  let last: ViewerFrame | undefined;
  return {
    spec,
    push(f) {
      last = f;
      if (!f.facePresent || f.eyeBlinkLeft === undefined || f.eyeBlinkRight === undefined) {
        lastT = undefined;
        return;
      }
      if (lastT !== undefined) faceMs += Math.min(250, Math.max(0, f.t - lastT));
      lastT = f.t;
      const l = f.eyeBlinkLeft;
      const r = f.eyeBlinkRight;
      if (l >= T.blinkClosedMin && r >= T.blinkClosedMin) {
        if (open) blinks++;
        open = false;
      } else if (l <= T.blinkOpenMax && r <= T.blinkOpenMax) open = true;
    },
    live() {
      if (!last) return { state: "unknown", readings: [] };
      if (!last.facePresent) return { state: "unknown", readings: [], hint: LIVE_HINTS.showFace };
      const { eyeBlinkLeft: l, eyeBlinkRight: r } = last;
      if (l === undefined || r === undefined) return { state: "unknown", readings: [] };
      const readings = eyeReadings(last, action === "blink" ? "min" : "max", T.blinkClosedMin).filter((m): m is ActionReading => m !== undefined);
      if (action === "blink") return { state: l >= T.blinkClosedMin && r >= T.blinkClosedMin ? "in" : "out", readings };
      const live: ActionLive = { state: blinks > 0 ? "out" : "in", readings, heldMs: blinks > 0 ? 0 : faceMs, needMs: T.noBlinkMinFaceShare * windowMs };
      if (blinks > 0) live.spent = true;
      return live;
    },
    result() {
      if (action === "blink") {
        const passed = blinks >= need;
        return {
          passed,
          progress: passed ? 1 : blinks / need,
          detail: need === 1 ? (passed ? "blink seen" : "no blink yet") : `${blinks} of ${need} blinks`,
        };
      }
      const needMs = T.noBlinkMinFaceShare * windowMs;
      const passed = blinks === 0 && faceMs >= needMs;
      return {
        passed,
        progress: blinks > 0 ? 0 : needMs > 0 ? Math.min(1, faceMs / needMs) : 1,
        detail: blinks > 0 ? `blinked${blinks > 1 ? ` ${blinks}×` : ""}` : `eyes open ${(faceMs / 1000).toFixed(1)} s`,
      };
    },
    reset() {
      blinks = faceMs = 0;
      open = false;
      lastT = undefined;
      last = undefined;
    },
  };
}
