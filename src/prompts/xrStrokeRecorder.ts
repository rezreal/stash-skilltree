// The stroke calibration for WebXR hand tracking, recorded inside the
// headset. Pure, driven by the XR ViewerFrames (xrBody.ts) and their t.
//
// The page isn't visible during an immersive session, so the flow needs no
// screen: it waits for tracked hands, counts down, records `strokeMs` of
// stroking and `restMs` of rest (the stroke-camera page's 5 s + 3 s), and
// turns them into a calibration with calibrateStrokeRel, in the same units
// as the webcam's. The page speaks the phases (XRStrokeCalibration.tsx).

import { calibrateStrokeRel, type RelSample, type StrokeCalibration } from "./stroke.ts";
import type { ViewerFrame } from "./types.ts";
import { XR_HINTS } from "./xrBody.ts";

export const XR_CALIBRATION = {
  countdownMs: 3000,
  strokeMs: 5000,
  restMs: 3000,
} as const;

export type XRRecorderPhase = "waiting" | "countdown" | "stroke" | "rest" | "done";

export type XRRecorderResult = { ok: true; calibration: StrokeCalibration } | { ok: false; problem: string };

export interface XRStrokeRecorder {
  /** one XR frame; returns the phase after it */
  push(f: ViewerFrame): XRRecorderPhase;
  readonly phase: XRRecorderPhase;
  /** set once the phase is "done" */
  readonly result: XRRecorderResult | undefined;
  reset(): void;
}

export function createXRStrokeRecorder(savedAt: () => string, timing: Partial<typeof XR_CALIBRATION> = {}): XRStrokeRecorder {
  const T = { ...XR_CALIBRATION, ...timing };
  let phase: XRRecorderPhase = "waiting";
  let since = 0;
  let stroking: RelSample[] = [];
  let resting: RelSample[] = [];
  let result: XRRecorderResult | undefined;

  const go = (p: XRRecorderPhase, t: number) => {
    phase = p;
    since = t;
  };

  return {
    push(f) {
      const t = f.t;
      if (phase === "done" || !Number.isFinite(t)) return phase;
      const hands = f.xr?.hands ?? {};
      const seen = hands.left !== undefined || hands.right !== undefined;
      const sample: RelSample = { t, ...hands };
      switch (phase) {
        case "waiting":
          if (seen) go("countdown", t);
          break;
        case "countdown":
          // hands gone before the start: wait for them again
          if (!seen) go("waiting", t);
          else if (t - since >= T.countdownMs) go("stroke", t);
          break;
        case "stroke":
          if (t - since >= T.strokeMs) {
            go("rest", t);
            resting.push(sample);
          } else stroking.push(sample);
          break;
        case "rest":
          if (t - since >= T.restMs) {
            result = calibrateStrokeRel(stroking, resting, savedAt(), {
              framing: () => XR_HINTS.hands,
              unseen: "The headset didn't see your hand at your lap often enough.",
              frames: "Too few frames from the headset. Try again.",
            });
            go("done", t);
          } else resting.push(sample);
          break;
      }
      return phase;
    },
    get phase() {
      return phase;
    },
    get result() {
      return result;
    },
    reset() {
      phase = "waiting";
      since = 0;
      stroking = [];
      resting = [];
      result = undefined;
    },
  };
}
