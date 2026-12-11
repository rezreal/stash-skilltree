// Head gaze in a VR headset (Pico Neo 3 / Pico 4 browser and alike).
//
// WebXR has no standard eye-tracking API and most Pico headsets have no eye
// cameras, so this follows the HEAD: where the head points, not the eyes.
// It is coarser than an eye tracker (you can look at a corner without
// turning your head), which the status says (signal: "head").
//
// The immersive session is owned by the stash-webxr plugin and published as
// window.stashXR (see README "WebXR integration"). Every XR frame the viewer
// pose's forward ray (or the controller's target ray, or a future eye-gaze
// pose from host.eyeGaze) is intersected with the virtual screen the host
// gives. That screen shows the page's viewport, so samples are viewport CSS
// px (status.space = "viewport") and skip the window-geometry mapping.
// Without a running session the connection is "disconnected", so attention
// falls back to focus + activity instead of pausing for a stalled tracker.

import { createListeners, createRateCounter, defaultNow, GLOBAL_TIMERS } from "./rate.ts";
import type { Timers } from "./rate.ts";
import type { EventTargetLike } from "./mouse.ts";
import type { GazeSample, GazeSource, GazeStatus, ScreenRect } from "./types.ts";
import {
  intersectScreen,
  poseRay,
  type Quat,
  type Vec3,
  type XRScreenPlane,
} from "./xrMath.ts";

// --- the minimal WebXR shapes used (structural; lib.dom has no WebXR types) ---------

export interface XRRigidTransformLike {
  position: Vec3 & { w?: number };
  orientation: Quat;
}

export interface XRPoseLike {
  transform: XRRigidTransformLike;
}

export interface XRInputSourceLike {
  handedness: string;
  targetRayMode: string;
  targetRaySpace: unknown;
}

export interface XRSessionLike {
  inputSources?: Iterable<XRInputSourceLike>;
}

export interface XRFrameLike {
  session?: XRSessionLike;
  getViewerPose(refSpace: unknown): XRPoseLike | null | undefined;
  getPose?(space: unknown, refSpace: unknown): XRPoseLike | null | undefined;
}

/** The virtual screen: its plane in refSpace, plus which viewport it shows. */
export interface StashXRScreen extends XRScreenPlane {
  /**
   * the page area the screen shows, CSS px; default the whole viewport
   * (window.innerWidth × innerHeight)
   */
  viewport?: { width: number; height: number };
}

/**
 * window.stashXR, published by stash-webxr (the contract; see README "WebXR
 * integration"). Feature-detected, never required.
 */
export interface StashXRHost {
  session: XRSessionLike | null;
  refSpace: unknown | null;
  /** cb(session) on start, cb(null) on end; returns unsubscribe */
  onSession(cb: (s: XRSessionLike | null) => void): () => void;
  /** every XR animation frame of the session; returns unsubscribe */
  onFrame(cb: (frame: XRFrameLike, refSpace: unknown) => void): () => void;
  /** the screen showing the page, in refSpace; null when none is placed */
  screen(): StashXRScreen | null;
  /**
   * seam for real eye tracking: the eye-gaze pose (forward = -Z) when the
   * browser exposes one, else null/absent -> head gaze
   */
  eyeGaze?(frame: XRFrameLike, refSpace: unknown): XRPoseLike | null;
}

export type WebXRRayMode = "head" | "controller";

export interface WebXRSourceOptions {
  /** the host, default window.stashXR */
  host?: () => StashXRHost | undefined;
  /** stashxr:ready is listened for here, default window */
  window?: EventTargetLike;
  /** viewport size CSS px, default window.innerWidth × innerHeight */
  viewport?: () => { width: number; height: number };
  now?: () => number;
  timers?: Timers;
  /** head (default) or the primary controller's ray (head when no controller pose) */
  rayMode?: WebXRRayMode;
  /**
   * hits on the screen's plane up to this many screen sizes beyond an edge
   * are valid "looking away" samples; further out, or a miss, is invalid.
   * Default 1.
   */
  maxOffscreen?: number;
  /** how often the live path is re-checked, ms (default 500) */
  pollMs?: number;
}


export const HEAD_GAZE_NOTE = "Head gaze: follows where your head points, not your eyes.";

declare global {
  interface Window {
    stashXR?: StashXRHost;
  }
}

function defaultViewport(): { width: number; height: number } {
  const w = globalThis.window as { innerWidth?: number; innerHeight?: number } | undefined;
  return { width: w?.innerWidth ?? 0, height: w?.innerHeight ?? 0 };
}

/** The primary controller's ray pose: a tracked pointer, right hand preferred. */
function controllerPose(frame: XRFrameLike, refSpace: unknown): XRPoseLike | undefined {
  const sources = frame.session?.inputSources;
  if (!sources || !frame.getPose) return undefined;
  let best: XRInputSourceLike | undefined;
  for (const s of sources) {
    if (s.targetRayMode !== "tracked-pointer") continue;
    if (!best || (s.handedness === "right" && best.handedness !== "right")) best = s;
  }
  return best ? (frame.getPose(best.targetRaySpace, refSpace) ?? undefined) : undefined;
}

export function createWebXRSource(opts: WebXRSourceOptions = {}): GazeSource {
  const getHost = opts.host ?? (() => (globalThis.window as Window | undefined)?.stashXR);
  const now = opts.now ?? defaultNow;
  const timers = opts.timers ?? GLOBAL_TIMERS;
  const viewport = opts.viewport ?? defaultViewport;
  const rayMode = opts.rayMode ?? "head";
  const maxOffscreen = opts.maxOffscreen ?? 1;
  const pollMs = opts.pollMs ?? 500;

  const samples = createListeners<GazeSample>();
  const statuses = createListeners<GazeStatus>();
  const rate = createRateCounter();

  let on = false;
  let win: EventTargetLike | undefined;
  let host: StashXRHost | undefined;
  let offHostSession: (() => void) | undefined;
  let offHostFrame: (() => void) | undefined;
  let timer: unknown;
  let eyes = false;
  let tracking = false;
  let lastScreen: ScreenRect = { x: 0, y: 0, width: 0, height: 0 };
  let lastEmitted: { live: boolean; tracking: boolean; eyes: boolean } | undefined;
  let lastStatusAt = -Infinity;

  function live(): boolean {
    return on && host !== undefined && host.session != null;
  }

  function status(): GazeStatus {
    if (!on) return { kind: "webxr", connection: "disconnected", signal: "head" };
    const t = now();
    if (!live()) {
      return {
        kind: "webxr",
        connection: "disconnected",
        signal: "head",
        message: host
          ? "No VR session: start one from the WebXR plugin."
          : "No VR session: the stash-webxr plugin isn't loaded.",
      };
    }
    return {
      kind: "webxr",
      connection: "connected",
      present: true,
      tracking,
      signal: eyes ? "eyes" : "head",
      space: "viewport",
      screen: lastScreen,
      rate: rate.rate(t),
      message: eyes ? "Eye gaze from the VR headset (WebXR)." : HEAD_GAZE_NOTE,
    };
  }

  function maybeEmitStatus(force = false): void {
    if (!on) return;
    const t = now();
    const cur = { live: live(), tracking, eyes };
    const changed =
      !lastEmitted || lastEmitted.live !== cur.live || lastEmitted.tracking !== cur.tracking || lastEmitted.eyes !== cur.eyes;
    if (force || changed || t - lastStatusAt >= 1000) {
      lastEmitted = cur;
      lastStatusAt = t;
      statuses.emit(status());
    }
  }

  function emitSample(u: number | undefined, v: number | undefined, size: { width: number; height: number }): void {
    const t = now();
    lastScreen = { x: 0, y: 0, width: size.width, height: size.height };
    const ok =
      u !== undefined &&
      v !== undefined &&
      Number.isFinite(u) &&
      Number.isFinite(v) &&
      size.width > 0 &&
      size.height > 0 &&
      u >= -maxOffscreen &&
      u <= 1 + maxOffscreen &&
      v >= -maxOffscreen &&
      v <= 1 + maxOffscreen;
    tracking = ok;
    rate.add(t);
    samples.emit(ok ? { t, x: u! * size.width, y: v! * size.height, valid: true } : { t, x: Number.NaN, y: Number.NaN, valid: false });
    maybeEmitStatus();
  }

  const onXRFrame = (frame: XRFrameLike, refSpace: unknown): void => {
    if (!on || !host) return;
    const screen = host.screen();
    const size = screen?.viewport ?? viewport();
    let pose: XRPoseLike | null | undefined;
    let fromEyes = false;
    try {
      pose = host.eyeGaze?.(frame, refSpace);
      fromEyes = pose != null;
      if (!pose && rayMode === "controller") pose = controllerPose(frame, refSpace);
      if (!pose) pose = frame.getViewerPose(refSpace);
    } catch {
      pose = undefined;
    }
    eyes = fromEyes;
    if (!pose || !screen) {
      emitSample(undefined, undefined, size);
      return;
    }
    const hit = intersectScreen(poseRay(pose.transform.position, pose.transform.orientation), screen);
    if (!hit.hit) emitSample(undefined, undefined, size);
    else emitSample(hit.u, hit.v, size);
  };

  function attachHost(h: StashXRHost): void {
    if (host === h) return;
    detachHost();
    host = h;
    offHostFrame = h.onFrame(onXRFrame);
    offHostSession = h.onSession(() => {
      eyes = false;
      maybeEmitStatus(true);
    });
    maybeEmitStatus(true);
  }

  function detachHost(): void {
    offHostFrame?.();
    offHostSession?.();
    offHostFrame = offHostSession = undefined;
    host = undefined;
  }

  const onReady = (): void => {
    const h = getHost();
    if (h) attachHost(h);
  };

  function poll(): void {
    timer = timers.setTimeout(() => {
      timer = undefined;
      if (!on) return;
      if (!host) onReady();
      maybeEmitStatus();
      poll();
    }, pollMs);
  }

  return {
    kind: "webxr",
    async connect() {
      if (on) return;
      win = opts.window ?? (globalThis.window as EventTargetLike | undefined);
      on = true;
      lastEmitted = undefined;
      win?.addEventListener("stashxr:ready", onReady);
      onReady();
      poll();
      maybeEmitStatus(true);
    },
    disconnect() {
      if (!on) return;
      on = false;
      if (timer !== undefined) timers.clearTimeout(timer);
      timer = undefined;
      detachHost();
      win?.removeEventListener("stashxr:ready", onReady);
      win = undefined;
      tracking = false;
      eyes = false;
      rate.reset();
      statuses.emit(status());
    },
    status,
    onSample: (cb) => samples.add(cb),
    onStatus: (cb) => statuses.add(cb),
  };
}
