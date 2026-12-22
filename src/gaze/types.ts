// Contract for phase 3 (eye tracking): gaze sources, screen-to-page mapping,
// calibration and attention from gaze. Shared by src/gaze (logic + sources)
// and the UI that uses it (src/player, calibration screen).

/**
 * tobii: Tobii 4C / ET5 / IS5 over WebUSB via the vendored tobiifree SDK.
 * webxr: a VR headset's HEAD gaze (where the head points, not the eyes):
 *   the viewer pose of a WebXR session published by stash-webxr.
 * mouse: development stand-in.
 */
export type GazeSourceKind = "tobii" | "webxr" | "mouse";

/** One gaze sample in SCREEN coordinates as the tracker reports them. */
export interface GazeSample {
  /** ms, performance.now() timebase */
  t: number;
  x: number;
  y: number;
  /** false when the tracker has no gaze (eyes closed, looking away, lost) */
  valid: boolean;
  /** tobii: which eyes the tracker found, and their distance from it when it says */
  eyes?: { left: boolean; right: boolean; distanceMm?: number };
}

export type GazeConnection = "disconnected" | "connecting" | "connected" | "error";

export interface ScreenRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Point3 {
  x: number;
  y: number;
  z: number;
}

/** Corners of the tracked display in mm in the tracker's frame (displayArea.ts). */
export interface DisplayCorners {
  tl: Point3;
  tr: Point3;
  bl: Point3;
}

export interface GazeStatus {
  kind: GazeSourceKind;
  connection: GazeConnection;
  /** a person is in front of the tracker (undefined = unknown) */
  present?: boolean;
  /** the tracker currently produces gaze */
  tracking?: boolean;
  /** the display the tracker is taken to be on: device px, x/y = its origin on the virtual desktop */
  screen?: ScreenRect;
  /** samples per second over the last second */
  rate?: number;
  message?: string;
  /** raw device status from the tracker (e.g. Tobii "Tracking", "DeviceNotConnected") */
  device?: string;
  /** physical size of the display the tracker is set up for in mm; absent when it isn't set up or doesn't say */
  displayMm?: { width: number; height: number };
  /** the display area as the tracker reports it, plausible or not */
  displayArea?: DisplayCorners;
  /** the reported area can't be a display (a reset tracker's few mm): the gaze is useless until it is set */
  displayUnset?: boolean;
  /**
   * what the gaze follows: the eyes (tobii, mouse) or only the head (webxr
   * head gaze, coarser). undefined = eyes.
   */
  signal?: "eyes" | "head";
  /**
   * coordinate space of the samples: "screen" (default) = the tracked
   * monitor's device px, mapped through the window geometry; "viewport" =
   * already viewport CSS px (webxr: the virtual screen shows the viewport),
   * so only the calibration is applied.
   */
  space?: "screen" | "viewport";
}

export interface GazeSource {
  readonly kind: GazeSourceKind;
  connect(): Promise<void>;
  disconnect(): void;
  status(): GazeStatus;
  /** returns an unsubscribe function */
  onSample(cb: (s: GazeSample) => void): () => void;
  onStatus(cb: (s: GazeStatus) => void): () => void;
  /** present when the tracker can calibrate itself (tobii) */
  readonly deviceCalibration?: DeviceCalibration;
  /**
   * Writes the display area into the tracker, reads it back and resolves
   * with what it holds; rejects when it didn't take. Changes the tracker's
   * own setup: only on an explicit click. On connect the source itself only
   * gives a reset tracker the area saved for the display back.
   */
  setDisplayArea?(corners: DisplayCorners): Promise<DisplayCorners>;
}

/**
 * Calibration done by the tracker itself. Points are in [0,1]² of the
 * screen the tracker is mounted on. start() remembers the calibration the
 * tracker had; a finished one is in use at once but stored, and re-applied
 * on every connect, only by commit(). Until then rollback() brings the
 * previous one back. The calls run one after the other.
 */
export interface DeviceCalibration {
  start(): Promise<void>;
  /** false when the tracker rejected the point */
  addPoint(xNorm: number, yNorm: number): Promise<boolean>;
  finish(): Promise<void>;
  /** the tracker's raw answers since start(), one line each, for a report */
  answers(): string[];
  /** false when the browser blocked storage */
  commit(): Promise<boolean>;
  /** "unchanged": there was nothing to undo; "unknown": no previous calibration to go back to */
  rollback(): Promise<"restored" | "unchanged" | "unknown">;
  /** a calibration is stored in this browser */
  stored(): boolean;
  /** forgets the stored one; the tracker keeps what it has until it loses power */
  clearStored(): void;
}

/** The browser window's placement, read from window/screen at sample time. */
export interface WindowGeometry {
  /** window.screenX / screenY (CSS px) */
  screenX: number;
  screenY: number;
  outerWidth: number;
  outerHeight: number;
  innerWidth: number;
  innerHeight: number;
  devicePixelRatio: number;
  /** document.fullscreenElement !== null */
  fullscreen: boolean;
}

/** A point in viewport CSS pixels (same space as getBoundingClientRect). */
export interface ViewportPoint {
  x: number;
  y: number;
}

/**
 * Affine correction applied after the geometric screen->viewport mapping:
 * x' = a*x + b*y + c, y' = d*x + e*y + f. Identity = no calibration.
 */
export interface Calibration {
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
  /** ISO time it was measured */
  createdAt: string;
  /** mean residual error after fitting, CSS px */
  errorPx: number;
  points: number;
  /** the display it was measured on (display.ts), CSS px; absent in older saves */
  display?: ScreenRect;
}

export interface GazeAttentionParams {
  /** extra margin around the target rect counted as inside, CSS px */
  marginPx: number;
  /** sliding window the decision is made over, ms */
  windowMs: number;
  /** share of samples in the window that must be valid and inside */
  minInsideShare: number;
  /** invalid stretches shorter than this are blinks and ignored, ms */
  blinkMs: number;
  /** no samples at all for this long = tracker stalled, ms */
  staleMs: number;
}

export const DEFAULT_GAZE_ATTENTION: GazeAttentionParams = {
  marginPx: 80,
  windowMs: 600,
  minInsideShare: 0.6,
  blinkMs: 350,
  staleMs: 1500,
};

export const IDENTITY_CALIBRATION: Calibration = {
  a: 1,
  b: 0,
  c: 0,
  d: 0,
  e: 1,
  f: 0,
  createdAt: "",
  errorPx: 0,
  points: 0,
};

export interface GazeSettings {
  source: GazeSourceKind | "off";
}

// --- attention from gaze (src/gaze/attention.ts) -------------------------------

/** The subset of DOMRect the attention classifier needs (viewport CSS px). */
export interface DOMRectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** A gaze sample already mapped to the viewport (point absent = no gaze). */
export interface GazeAttentionSample {
  /** ms, same timebase as GazeSample.t */
  t: number;
  point?: ViewportPoint;
  valid: boolean;
}

export type GazeAttentionReason = "inside" | "outside" | "blink" | "no-gaze" | "stale";

export interface GazeAttentionResult {
  attending: boolean;
  /**
   * inside/outside: decided by insideShare; blink: a short gap is in progress
   * and counted as the state before it; no-gaze: invalid for longer than
   * blinkMs; stale: no samples for staleMs (tracker stalled).
   */
  reason: GazeAttentionReason;
  /** time-weighted share of the window that was valid and inside, 0..1 */
  insideShare: number;
}
