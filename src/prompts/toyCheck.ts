// Prompt checks judged from Toy Sync's pressure sensor (the DG-Lab Civet,
// read by the Toy Sync plugin; src/integrations/toysync.ts turns its window
// events into ToyEvents). Pure, stateful, t in ms (performance.now()).
//
// edge ("edge for me, then hands off"): the edge is reached when Toy Sync
//   takes one (toysync:edge, only while its edging is armed) or its density
//   reaches the threshold (toysync:status, also outside edging scenes). After
//   the edge the hands must come off: the webcam's (or WebXR's) stroke
//   tracker (stroke.ts) watches from edgeGraceMs after it, and stroking for
//   more than edgeStrokeToleranceMs (the tracker's lag) fails. Hands off for edgeHandsOffSec
//   fills the progress; the window ending earlier, or no camera evidence
//   (no camera, the lap out of view), still passes on the edge alone.
//   An orgasm in the window fails it.
// no_orgasm ("don't cum"): fails at an orgasm; passes when the sensor was
//   live for at least noOrgasmMinSensorShare of the window (else no evidence).
// orgasm ("cum now"): passes at an orgasm. The session allows release in
//   Toy Sync while it runs (schedule.ts releaseFor), and denies it during
//   edge and no_orgasm windows.

import { spaceHands } from "./body3d.ts";
import { createHoldTracker } from "./hold.ts";
import { POSTURE_HINTS } from "./posture.ts";
import { cameraOf, createCameraPicker, strokeClear } from "./cameraPick.ts";
import { createStrokeTracker, type StrokeCalibration } from "./stroke.ts";
import { XR_HINTS } from "./xrBody.ts";
import type { HoldState } from "./hold.ts";
import type { CheckResult, PromptSpec, ToyAction, ToyEvent, ViewerFrame } from "./types.ts";

export const TOY_THRESHOLDS = {
  /** after the edge the hands stay off this long for full progress, s */
  edgeHandsOffSec: 5,
  /** stroking this soon after the edge doesn't count (reaction time), ms */
  edgeGraceMs: 2000,
  /**
   * stroking after the grace for longer than this (summed) fails the edge, ms:
   * the stroke tracker says "stroking" until the last swing is gapMs old
   * (stroke.ts: 1.2 s, up to 2.5 s for a slow calibrated stroke)
   */
  edgeStrokeToleranceMs: 2500,
  /** a reading older than this: the sensor is gone (Toy Sync's Civet reads every 100 ms), ms */
  sensorStaleMs: 1500,
  /** no_orgasm: the sensor must be live at least this share of the window */
  noOrgasmMinSensorShare: 0.6,
} as const;

export const TOY_HINTS = {
  handsOff: "Hands off! You reached the edge",
  noSensor: "No reading from the Toy Sync sensor",
} as const;

export interface ToyCheckOptions {
  /** the viewer's stroke-camera calibration (edge: hands off after it) */
  stroke?: StrokeCalibration;
  /** the same for WebXR hand tracking */
  xrStroke?: StrokeCalibration;
}

export interface ToyCheck {
  readonly spec: PromptSpec;
  /** webcam / XR frames (edge: hands off after the edge) */
  push(frame: ViewerFrame): void;
  pushToy(event: ToyEvent): void;
  result(): CheckResult;
  reset(): void;
}

export function createToyCheck(spec: PromptSpec, action: ToyAction, opts?: ToyCheckOptions): ToyCheck {
  const T = TOY_THRESHOLDS;
  const windowMs = Math.max(0, spec.end - spec.start) * 1000;

  let lastReading: number | undefined;
  let sensorMs = 0;
  let edgedAt: number | undefined;
  let bestShare = 0;
  let came = false;
  let cameAllowed = false;

  // edge: the hands after it
  let camera = createStrokeTracker(opts?.stroke);
  /** the second webcam's; the clearer of the two counts */
  let camera2 = createStrokeTracker();
  const picker = createCameraPicker();
  let xr: ReturnType<typeof createStrokeTracker> | undefined;
  const handsOff = createHoldTracker({ needMs: T.edgeHandsOffSec * 1000, maxDtMs: 500 });
  let prevFrame: { t: number; stroking: boolean } | undefined;
  let strokeMs = 0;
  let judged = false;
  let hint: string | undefined;

  function reading(t: number): void {
    if (lastReading !== undefined && t > lastReading) sensorMs += Math.min(t - lastReading, T.sensorStaleMs);
    lastReading = t;
  }

  function edge(t: number): void {
    if (edgedAt === undefined) edgedAt = t;
  }

  function frame(f: ViewerFrame): void {
    let state: HoldState;
    let tracker = camera;
    if (f.xr) {
      tracker = xr ??= createStrokeTracker(opts?.xrStroke);
      state = tracker.pushRel(f.t, f.xr.hands, f.xr.hint ?? XR_HINTS.hands);
    } else {
      const id = cameraOf(f);
      tracker = id === 0 ? camera : camera2;
      state = tracker.push(f.t, f.pose, f.aspect, spaceHands(f), f.hands);
      picker.push(id, f.t, state === "unknown" ? 0 : strokeClear(f));
      if (picker.active !== id) return;
    }
    // the tracker always runs (it needs the swings before the edge); only time after the grace counts
    if (edgedAt === undefined || f.t < edgedAt + T.edgeGraceMs) {
      prevFrame = undefined;
      return;
    }
    const stroking = state === "in";
    if (prevFrame !== undefined && prevFrame.stroking && f.t > prevFrame.t) strokeMs += Math.min(f.t - prevFrame.t, 500);
    prevFrame = state === "unknown" ? undefined : { t: f.t, stroking };
    if (state !== "unknown") judged = true;
    handsOff.push(f.t, state === "unknown" ? "unknown" : stroking ? "out" : "in");
    hint = stroking ? TOY_HINTS.handsOff : state === "unknown" ? (tracker.hint ?? POSTURE_HINTS.notInView) : undefined;
  }

  function edgeResult(): CheckResult {
    if (came) return { passed: false, progress: 0, detail: "came" };
    if (edgedAt === undefined) {
      const r: CheckResult = {
        passed: false,
        progress: Math.min(0.5, bestShare / 2),
        detail: lastReading === undefined ? "no sensor reading" : `${Math.floor(bestShare * 100)}% of the edge`,
      };
      if (lastReading === undefined) r.hint = TOY_HINTS.noSensor;
      return r;
    }
    if (strokeMs > T.edgeStrokeToleranceMs) {
      return { passed: false, progress: 0.5, detail: "kept stroking after the edge", hint: TOY_HINTS.handsOff };
    }
    const off = handsOff.passed ? 1 : handsOff.bestMs / handsOff.needMs;
    const r: CheckResult = {
      passed: true,
      progress: judged ? 0.5 + off / 2 : 1,
      detail: !judged ? "edge reached" : handsOff.passed ? "edge reached, hands off" : "edge reached, hands coming off",
    };
    if (hint !== undefined) r.hint = hint;
    return r;
  }

  return {
    spec,
    push(f) {
      if (action === "edge") frame(f);
    },
    pushToy(e) {
      if (!Number.isFinite(e.t)) return;
      switch (e.type) {
        case "sensor":
          reading(e.t);
          break;
        case "density":
          if (e.threshold > 0 && Number.isFinite(e.density)) {
            bestShare = Math.max(bestShare, Math.min(1, e.density / e.threshold));
            if (e.density >= e.threshold) edge(e.t);
          }
          break;
        case "edge":
          bestShare = 1;
          edge(e.t);
          break;
        case "orgasm":
          came = true;
          cameAllowed = e.allowed;
          break;
      }
    },
    result() {
      switch (action) {
        case "edge":
          return edgeResult();
        case "orgasm":
          return came
            ? { passed: true, progress: 1, detail: cameAllowed ? "came" : "came (release was denied in Toy Sync)" }
            : { passed: false, progress: 0, detail: lastReading === undefined ? "no sensor reading" : "not yet" };
        case "no_orgasm": {
          if (came) return { passed: false, progress: 0, detail: "came" };
          const needMs = T.noOrgasmMinSensorShare * windowMs;
          const passed = sensorMs >= needMs;
          const r: CheckResult = {
            passed,
            progress: needMs > 0 ? Math.min(1, sensorMs / needMs) : 1,
            detail: lastReading === undefined ? "no sensor reading" : `held back ${(sensorMs / 1000).toFixed(0)} s`,
          };
          if (lastReading === undefined) r.hint = TOY_HINTS.noSensor;
          return r;
        }
      }
    },
    reset() {
      lastReading = edgedAt = prevFrame = hint = undefined;
      sensorMs = bestShare = strokeMs = 0;
      came = cameAllowed = judged = false;
      camera = createStrokeTracker(opts?.stroke);
      camera2 = createStrokeTracker();
      picker.reset();
      xr = undefined;
      handsOff.reset();
    },
  };
}
