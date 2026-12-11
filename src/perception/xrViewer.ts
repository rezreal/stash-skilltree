// The viewer seen by a VR headset instead of a webcam: WebXR hand tracking
// and the head pose of the immersive session that stash-webxr publishes as
// window.stashXR (README "WebXR integration"), turned into ViewerFrames for
// the action checks (src/prompts/xrBody.ts does the math).
//
// Every XR frame of the session (throttled to maxHz) reads the viewer pose
// and, for each input source with an XRHand, the joints xrBody uses via
// frame.getJointPose. Hands exist only when the session was granted the
// "hand-tracking" feature and the headset tracks hands (not controllers).
//
// state():
// - "no-host": stash-webxr isn't loaded;
// - "no-session": no immersive session runs;
// - "no-hand-tracking": the session was not granted "hand-tracking" (or the
//   browser doesn't say and no hand was seen yet);
// - "hands": the session tracks hands. The frames go to the action checks
//   in place of the webcam's, also while the hands are momentarily out of
//   view (those frames carry the "keep your hands in view" hint).
// It is "hands" while session.enabledFeatures includes "hand-tracking", or,
// when the browser doesn't list enabledFeatures, while a hand was seen in
// the last handsSeenMs.

import { defaultNow, GLOBAL_TIMERS, type Timers } from "../gaze/rate.ts";
import type { EventTargetLike } from "../gaze/mouse.ts";
import type { StashXRHost, XRFrameLike, XRPoseLike, XRSessionLike } from "../gaze/webxr.ts";
import type { Vec3 } from "../gaze/xrMath.ts";
import type { ViewerFrame } from "../prompts/types.ts";
import { createXRFrameBuilder, type XRBodySnapshot, type XRHandJoints } from "../prompts/xrBody.ts";

// --- the WebXR shapes used beyond webxr.ts's (structural) --------------------------

export interface XRHandLike {
  get(joint: string): unknown;
}

export interface XRHandSourceLike {
  handedness: string;
  hand?: XRHandLike | null;
}

export type XRHandsFrame = XRFrameLike & {
  session?: XRSessionLike & { inputSources?: Iterable<XRHandSourceLike>; enabledFeatures?: readonly string[] };
  getJointPose?(joint: unknown, refSpace: unknown): XRPoseLike | null | undefined;
};

export type XRHandsState = "no-host" | "no-session" | "no-hand-tracking" | "hands";

/** joint names (WebXR Hand Input) per XRHandJoints field */
export const XR_JOINTS: Readonly<Record<keyof XRHandJoints, string>> = {
  wrist: "wrist",
  palm: "middle-finger-metacarpal",
  thumbTip: "thumb-tip",
  indexTip: "index-finger-tip",
  middleTip: "middle-finger-tip",
};

const v3 = (p: { x: number; y: number; z: number }): Vec3 => ({ x: p.x, y: p.y, z: p.z });
const finite = (p: { x: number; y: number; z: number } | undefined): boolean =>
  !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);

/** One XR frame as plain data: the viewer pose and the tracked hands' joints. */
export function readXRSnapshot(frame: XRHandsFrame, refSpace: unknown, t: number): XRBodySnapshot {
  const snap: XRBodySnapshot = { t };
  try {
    const pose = frame.getViewerPose(refSpace);
    const tr = pose?.transform;
    if (tr && finite(tr.position) && Number.isFinite(tr.orientation.w)) {
      snap.head = { position: v3(tr.position), orientation: { ...tr.orientation } };
    }
  } catch {
    // no head this frame
  }
  const sources = frame.session?.inputSources;
  if (!sources || !frame.getJointPose) return snap;
  for (const src of sources) {
    const hand = src.hand;
    if (!hand || (src.handedness !== "left" && src.handedness !== "right")) continue;
    const joints: XRHandJoints = {};
    let any = false;
    for (const key of Object.keys(XR_JOINTS) as (keyof XRHandJoints)[]) {
      try {
        const space = hand.get(XR_JOINTS[key]);
        if (space === undefined || space === null) continue;
        const p = frame.getJointPose(space, refSpace)?.transform.position;
        if (p && finite(p)) {
          joints[key] = v3(p);
          any = true;
        }
      } catch {
        // joint not tracked
      }
    }
    if (any) snap[src.handedness] = joints;
  }
  return snap;
}

/** Does the session track hands? (see the top) */
export function xrHandsState(
  host: StashXRHost | undefined,
  lastHandAt: number | undefined,
  nowMs: number,
  handsSeenMs: number,
): XRHandsState {
  if (!host) return "no-host";
  const session = host.session as (XRSessionLike & { enabledFeatures?: readonly string[] }) | null;
  if (!session) return "no-session";
  const features = session.enabledFeatures;
  if (features !== undefined && features !== null) return features.includes("hand-tracking") ? "hands" : "no-hand-tracking";
  return lastHandAt !== undefined && nowMs - lastHandAt <= handsSeenMs ? "hands" : "no-hand-tracking";
}

export interface XRViewerOptions {
  /** the host, default window.stashXR */
  host?: () => StashXRHost | undefined;
  /** stashxr:ready is listened for here, default window */
  window?: EventTargetLike;
  now?: () => number;
  timers?: Timers;
  /** frames per second handed to the checks at most (default 30) */
  maxHz?: number;
  /** without enabledFeatures: hands count as tracked this long after the last one seen (default 2000 ms) */
  handsSeenMs?: number;
  /** how often the host and the state are re-checked, ms (default 500) */
  pollMs?: number;
}

export interface XRViewer {
  start(): void;
  stop(): void;
  state(nowMs?: number): XRHandsState;
  /** state() === "hands": the action checks use these frames instead of the webcam's */
  live(nowMs?: number): boolean;
  latest(): ViewerFrame | null;
  /** every frame handed to the checks; returns an unsubscribe */
  subscribe(cb: (f: ViewerFrame) => void): () => void;
  /** state changes; returns an unsubscribe */
  onChange(cb: () => void): () => void;
}

export function createXRViewer(opts: XRViewerOptions = {}): XRViewer {
  const getHost = opts.host ?? (() => (globalThis.window as Window | undefined)?.stashXR);
  const now = opts.now ?? defaultNow;
  const timers = opts.timers ?? GLOBAL_TIMERS;
  const minGap = 1000 / Math.max(1, opts.maxHz ?? 30);
  const handsSeenMs = opts.handsSeenMs ?? 2000;
  const pollMs = opts.pollMs ?? 500;

  const frames = new Set<(f: ViewerFrame) => void>();
  const changes = new Set<() => void>();
  const builder = createXRFrameBuilder();
  let on = false;
  let win: EventTargetLike | undefined;
  let host: StashXRHost | undefined;
  let offFrame: (() => void) | undefined;
  let offSession: (() => void) | undefined;
  let timer: unknown;
  let lastAt = -Infinity;
  let lastHandAt: number | undefined;
  let latest: ViewerFrame | null = null;
  let lastState: XRHandsState | undefined;

  const state = (nowMs = now()): XRHandsState => (on ? xrHandsState(host, lastHandAt, nowMs, handsSeenMs) : "no-host");

  function check(): void {
    const s = state();
    if (s === lastState) return;
    lastState = s;
    if (s !== "hands") {
      latest = null;
      builder.reset();
    }
    for (const cb of [...changes]) {
      try {
        cb();
      } catch (err) {
        console.error("[skilltree] xr viewer listener failed", err);
      }
    }
  }

  const onXRFrame = (frame: XRFrameLike, refSpace: unknown): void => {
    if (!on) return;
    const t = now();
    // 10 % slack: at 90 Hz every third frame, not every fourth
    if (t - lastAt < minGap * 0.9) return;
    lastAt = t;
    const snap = readXRSnapshot(frame as XRHandsFrame, refSpace, t);
    if (snap.left || snap.right) lastHandAt = t;
    check();
    if (state(t) !== "hands") return;
    const f = builder.push(snap);
    latest = f;
    for (const cb of [...frames]) {
      try {
        cb(f);
      } catch (err) {
        console.error("[skilltree] xr viewer frame listener failed", err);
      }
    }
  };

  function attach(h: StashXRHost): void {
    if (host === h) return;
    detach();
    host = h;
    offFrame = h.onFrame(onXRFrame);
    offSession = h.onSession(() => {
      builder.reset();
      lastHandAt = undefined;
      check();
    });
    check();
  }

  function detach(): void {
    offFrame?.();
    offSession?.();
    offFrame = offSession = undefined;
    host = undefined;
  }

  const onReady = (): void => {
    const h = getHost();
    if (h) attach(h);
  };

  function poll(): void {
    timer = timers.setTimeout(() => {
      timer = undefined;
      if (!on) return;
      if (!host) onReady();
      check();
      poll();
    }, pollMs);
  }

  return {
    start() {
      if (on) return;
      on = true;
      win = opts.window ?? (globalThis.window as EventTargetLike | undefined);
      win?.addEventListener("stashxr:ready", onReady);
      onReady();
      poll();
      check();
    },
    stop() {
      if (!on) return;
      on = false;
      if (timer !== undefined) timers.clearTimeout(timer);
      timer = undefined;
      detach();
      win?.removeEventListener("stashxr:ready", onReady);
      win = undefined;
      lastHandAt = undefined;
      lastAt = -Infinity;
      check();
    },
    state,
    live: (nowMs) => state(nowMs) === "hands",
    latest: () => latest,
    subscribe(cb) {
      frames.add(cb);
      return () => void frames.delete(cb);
    },
    onChange(cb) {
      changes.add(cb);
      return () => void changes.delete(cb);
    },
  };
}
