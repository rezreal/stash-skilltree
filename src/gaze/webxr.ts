// Head gaze in a VR headset (Pico Neo 3 / Pico 4 browser and alike).
//
// WebXR has no standard eye-tracking API and most Pico headsets have no eye
// cameras, so this follows the HEAD: where the head points, not the eyes.
// It is coarser than an eye tracker (you can look at a corner without
// turning your head), which the status says (signal: "head").
//
// Two paths, whichever is live:
// 1. WebXR (immersive session owned by the stash-webxr plugin, published as
//    window.stashXR, see README "WebXR integration"): every XR frame the
//    viewer pose's forward ray (or the controller's target ray, or a future
//    eye-gaze pose from host.eyeGaze) is intersected with the virtual screen
//    the host gives. That screen shows the page's viewport, so samples are
//    viewport CSS px (status.space = "viewport") and skip the window-geometry
//    mapping.
// 2. deviceorientation while a video is fullscreen (the Pico browser's own
//    video player; there is no XR session then): the head's yaw/pitch
//    relative to where it pointed when fullscreen began is projected onto a
//    flat screen of `fullscreenFovDeg` width centred in view. UNVERIFIED on
//    real hardware: whether the Pico browser fires deviceorientation in its
//    fullscreen player at all.
// Neither live -> connection "disconnected", so attention falls back to
// focus + activity instead of pausing for a stalled tracker.

import { createListeners, createRateCounter, defaultNow, GLOBAL_TIMERS } from "./rate.ts";
import type { Timers } from "./rate.ts";
import type { EventTargetLike } from "./mouse.ts";
import type { GazeSample, GazeSource, GazeStatus, ScreenRect } from "./types.ts";
import {
  intersectScreen,
  orientationMatrix,
  poseRay,
  relativeYawPitch,
  yawPitchToScreen,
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
  /** stashxr:ready and deviceorientation are listened for here, default window */
  window?: EventTargetLike;
  /** fullscreenchange is listened for here, default document */
  document?: EventTargetLike;
  /** a video (or anything) is fullscreen, default document.fullscreenElement != null */
  isFullscreen?: () => boolean;
  /** viewport size CSS px, default window.innerWidth × innerHeight */
  viewport?: () => { width: number; height: number };
  /** screen.orientation.angle, default read from window.screen */
  screenAngle?: () => number;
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
  /** horizontal angle the fullscreen video spans in the headset, degrees (default 90) */
  fullscreenFovDeg?: number;
  /** without deviceorientation events for this long the fallback is down, ms (default 1000) */
  orientationTimeoutMs?: number;
  /** how often the live path is re-checked, ms (default 500) */
  pollMs?: number;
  /** turn the deviceorientation fallback off (default on) */
  orientationFallback?: boolean;
}

export type WebXRMode = "xr" | "orientation" | "none";

export interface WebXRGazeSource extends GazeSource {
  /** which path delivers gaze right now */
  mode(): WebXRMode;
  /** fullscreen fallback: the current head direction becomes the screen centre */
  recenter(): void;
}

export const HEAD_GAZE_NOTE = "Head gaze: follows where your head points, not your eyes.";

interface OrientationReading {
  t: number;
  matrix: number[];
}

declare global {
  interface Window {
    stashXR?: StashXRHost;
  }
}

function defaultViewport(): { width: number; height: number } {
  const w = globalThis.window as { innerWidth?: number; innerHeight?: number } | undefined;
  return { width: w?.innerWidth ?? 0, height: w?.innerHeight ?? 0 };
}

function defaultScreenAngle(): number {
  const s = globalThis.screen as { orientation?: { angle?: number } } | undefined;
  const a = s?.orientation?.angle;
  if (typeof a === "number") return a;
  const legacy = (globalThis.window as { orientation?: unknown } | undefined)?.orientation;
  return typeof legacy === "number" ? legacy : 0;
}

function defaultFullscreen(): boolean {
  const d = globalThis.document as { fullscreenElement?: unknown; webkitFullscreenElement?: unknown } | undefined;
  return d !== undefined && (d.fullscreenElement != null || d.webkitFullscreenElement != null);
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

export function createWebXRSource(opts: WebXRSourceOptions = {}): WebXRGazeSource {
  const getHost = opts.host ?? (() => (globalThis.window as Window | undefined)?.stashXR);
  const now = opts.now ?? defaultNow;
  const timers = opts.timers ?? GLOBAL_TIMERS;
  const viewport = opts.viewport ?? defaultViewport;
  const screenAngle = opts.screenAngle ?? defaultScreenAngle;
  const isFullscreen = opts.isFullscreen ?? defaultFullscreen;
  const rayMode = opts.rayMode ?? "head";
  const maxOffscreen = opts.maxOffscreen ?? 1;
  const fovDeg = opts.fullscreenFovDeg ?? 90;
  const orientationTimeoutMs = opts.orientationTimeoutMs ?? 1000;
  const pollMs = opts.pollMs ?? 500;
  const useOrientation = opts.orientationFallback ?? true;

  const samples = createListeners<GazeSample>();
  const statuses = createListeners<GazeStatus>();
  const rate = createRateCounter();

  let on = false;
  let win: EventTargetLike | undefined;
  let doc: EventTargetLike | undefined;
  let host: StashXRHost | undefined;
  let offHostSession: (() => void) | undefined;
  let offHostFrame: (() => void) | undefined;
  let timer: unknown;
  let lastOrientation: OrientationReading | undefined;
  let reference: number[] | undefined;
  let eyes = false;
  let tracking = false;
  let lastScreen: ScreenRect = { x: 0, y: 0, width: 0, height: 0 };
  let lastEmitted: { mode: WebXRMode; tracking: boolean; eyes: boolean } | undefined;
  let lastStatusAt = -Infinity;

  function xrLive(): boolean {
    return host !== undefined && host.session != null;
  }

  function orientationLive(t: number): boolean {
    return useOrientation && lastOrientation !== undefined && t - lastOrientation.t <= orientationTimeoutMs && isFullscreen();
  }

  function mode(t: number = now()): WebXRMode {
    if (!on) return "none";
    if (xrLive()) return "xr";
    if (orientationLive(t)) return "orientation";
    return "none";
  }

  function status(): GazeStatus {
    if (!on) return { kind: "webxr", connection: "disconnected", signal: "head" };
    const t = now();
    const m = mode(t);
    if (m === "none") {
      return {
        kind: "webxr",
        connection: "disconnected",
        signal: "head",
        message: host
          ? "No VR session: start one from the WebXR plugin, or play the video fullscreen in the headset."
          : "No VR session: the stash-webxr plugin isn't loaded; play the video fullscreen in the headset for head gaze.",
      };
    }
    return {
      kind: "webxr",
      connection: "connected",
      present: true,
      tracking,
      signal: m === "xr" && eyes ? "eyes" : "head",
      space: "viewport",
      screen: lastScreen,
      rate: rate.rate(t),
      message:
        m === "xr"
          ? eyes
            ? "Eye gaze from the VR headset (WebXR)."
            : `${HEAD_GAZE_NOTE} (VR session)`
          : `${HEAD_GAZE_NOTE} (fullscreen video, from device orientation)`,
    };
  }

  function maybeEmitStatus(force = false): void {
    if (!on) return;
    const t = now();
    const m = mode(t);
    const cur = { mode: m, tracking, eyes };
    const changed =
      !lastEmitted || lastEmitted.mode !== cur.mode || lastEmitted.tracking !== cur.tracking || lastEmitted.eyes !== cur.eyes;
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

  // --- path 1: WebXR frames ------------------------------------------------------------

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

  // --- path 2: deviceorientation while fullscreen ---------------------------------------

  const onOrientation = (e: Event): void => {
    const o = e as DeviceOrientationEvent;
    if (o.alpha == null || o.beta == null || o.gamma == null) return; // no sensor
    if (![o.alpha, o.beta, o.gamma].every(Number.isFinite)) return;
    const t = now();
    const matrix = orientationMatrix(o.alpha, o.beta, o.gamma, screenAngle());
    lastOrientation = { t, matrix };
    if (!isFullscreen()) {
      reference = undefined;
      maybeEmitStatus();
      return;
    }
    if (xrLive()) return; // the XR pose is better
    reference ??= matrix;
    const size = viewport();
    const { yaw, pitch } = relativeYawPitch(reference, matrix);
    const aspect = size.width > 0 && size.height > 0 ? size.height / size.width : 9 / 16;
    const vFov = (2 * Math.atan(Math.tan((fovDeg * Math.PI) / 360) * aspect) * 180) / Math.PI;
    const p = yawPitchToScreen(yaw, pitch, fovDeg, vFov);
    emitSample(p?.u, p?.v, size);
  };

  const onFullscreenChange = (): void => {
    // the player puts the video in front of you: centre on the next reading
    reference = undefined;
    maybeEmitStatus(true);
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
      doc = opts.document ?? (globalThis.document as EventTargetLike | undefined);
      on = true;
      lastEmitted = undefined;
      win?.addEventListener("stashxr:ready", onReady);
      if (useOrientation) {
        win?.addEventListener("deviceorientation", onOrientation);
        doc?.addEventListener("fullscreenchange", onFullscreenChange);
        doc?.addEventListener("webkitfullscreenchange", onFullscreenChange);
      }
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
      win?.removeEventListener("deviceorientation", onOrientation);
      doc?.removeEventListener("fullscreenchange", onFullscreenChange);
      doc?.removeEventListener("webkitfullscreenchange", onFullscreenChange);
      win = doc = undefined;
      lastOrientation = undefined;
      reference = undefined;
      tracking = false;
      eyes = false;
      rate.reset();
      statuses.emit(status());
    },
    status,
    onSample: (cb) => samples.add(cb),
    onStatus: (cb) => statuses.add(cb),
    mode: () => mode(),
    recenter() {
      reference = undefined;
    },
  };
}
