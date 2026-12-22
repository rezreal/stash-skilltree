// Per-viewer conveniences kept in localStorage. Every access is guarded:
// private windows and blocked storage simply mean nothing is remembered.
import { parseStrokeCalibration, type StrokeCalibration } from "../prompts/stroke.ts";

const PERFORMER_KEY = "skilltree.play.performer";
export const CALIBRATION_KEY = "skilltree.calibration";
const SHOW_GAZE_KEY = "skilltree.play.showGaze";
const TEST_MODE_KEY = "skilltree.play.testMode";
const SHOW_CAMERA_KEY = "skilltree.play.showCamera";
export const STROKE_CALIBRATION_KEY = "skilltree.strokeCalibration";
export const XR_STROKE_CALIBRATION_KEY = "skilltree.xrStrokeCalibration";

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function storage(): StorageLike | undefined {
  try {
    return (globalThis as { localStorage?: StorageLike }).localStorage;
  } catch {
    return undefined;
  }
}

/** localStorage, undefined when the browser blocks it */
export function browserStorage(): StorageLike | undefined {
  return storage();
}

export function loadCurrentPerformer(store: StorageLike | undefined = storage()): string | undefined {
  try {
    const v = store?.getItem(PERFORMER_KEY);
    return v ? v : undefined;
  } catch {
    return undefined;
  }
}

export function saveCurrentPerformer(id: string | undefined, store: StorageLike | undefined = storage()): void {
  try {
    if (id) store?.setItem(PERFORMER_KEY, id);
    else store?.removeItem(PERFORMER_KEY);
  } catch {
    // not remembered; the choice still holds for this page view
  }
}

/** the stored gaze calibration as text (serializeCalibration), undefined when none */
export function loadCalibrationText(store: StorageLike | undefined = storage()): string | undefined {
  try {
    const v = store?.getItem(CALIBRATION_KEY);
    return v ? v : undefined;
  } catch {
    return undefined;
  }
}

/** stores the calibration text; undefined removes it (identity). false when storage is blocked. */
export function saveCalibrationText(text: string | undefined, store: StorageLike | undefined = storage()): boolean {
  try {
    if (!store) return false;
    if (text) store.setItem(CALIBRATION_KEY, text);
    else store.removeItem(CALIBRATION_KEY);
    return true;
  } catch {
    return false;
  }
}

/** the "Show gaze" toggle of the player; off by default */
export function loadShowGaze(store: StorageLike | undefined = storage()): boolean {
  try {
    return store?.getItem(SHOW_GAZE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveShowGaze(on: boolean, store: StorageLike | undefined = storage()): void {
  try {
    if (on) store?.setItem(SHOW_GAZE_KEY, "1");
    else store?.removeItem(SHOW_GAZE_KEY);
  } catch {
    // not remembered
  }
}

/** the choice screen's "Test mode" toggle; off by default */
export function loadTestMode(store: StorageLike | undefined = storage()): boolean {
  try {
    return store?.getItem(TEST_MODE_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveTestMode(on: boolean, store: StorageLike | undefined = storage()): void {
  try {
    if (on) store?.setItem(TEST_MODE_KEY, "1");
    else store?.removeItem(TEST_MODE_KEY);
  } catch {
    // not remembered; the toggle still holds for this page view
  }
}

/** the "Show my camera" toggle of the session (picture-in-picture preview); off by default */
export function loadShowCamera(store: StorageLike | undefined = storage()): boolean {
  try {
    return store?.getItem(SHOW_CAMERA_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveShowCamera(on: boolean, store: StorageLike | undefined = storage()): void {
  try {
    if (on) store?.setItem(SHOW_CAMERA_KEY, "1");
    else store?.removeItem(SHOW_CAMERA_KEY);
  } catch {
    // not remembered
  }
}

/** the stroke-camera calibration of this browser (camera angle and room are per device) */
export function loadStrokeCalibration(store: StorageLike | undefined = storage()): StrokeCalibration | undefined {
  try {
    return parseStrokeCalibration(store?.getItem(STROKE_CALIBRATION_KEY) ?? undefined);
  } catch {
    return undefined;
  }
}

/** stores the calibration; undefined removes it. false when storage is blocked. */
export function saveStrokeCalibration(cal: StrokeCalibration | undefined, store: StorageLike | undefined = storage()): boolean {
  try {
    if (!store) return false;
    if (cal) store.setItem(STROKE_CALIBRATION_KEY, JSON.stringify(cal));
    else store.removeItem(STROKE_CALIBRATION_KEY);
    return true;
  } catch {
    return false;
  }
}

/** the stroke calibration for WebXR hand tracking in this browser (a headset's own) */
export function loadXRStrokeCalibration(store: StorageLike | undefined = storage()): StrokeCalibration | undefined {
  try {
    return parseStrokeCalibration(store?.getItem(XR_STROKE_CALIBRATION_KEY) ?? undefined);
  } catch {
    return undefined;
  }
}

/** stores the XR calibration; undefined removes it. false when storage is blocked. */
export function saveXRStrokeCalibration(cal: StrokeCalibration | undefined, store: StorageLike | undefined = storage()): boolean {
  try {
    if (!store) return false;
    if (cal) store.setItem(XR_STROKE_CALIBRATION_KEY, JSON.stringify(cal));
    else store.removeItem(XR_STROKE_CALIBRATION_KEY);
    return true;
  } catch {
    return false;
  }
}

export const WIDE_CAMERA_KEY = "skilltree.wideCamera";

/** the webcam is asked for a 16:9 picture (webcam test page); per browser, since it is about the camera */
export function loadWideCamera(store: StorageLike | undefined = storage()): boolean {
  try {
    return store?.getItem(WIDE_CAMERA_KEY) === "1";
  } catch {
    return false;
  }
}

export function saveWideCamera(on: boolean, store: StorageLike | undefined = storage()): void {
  try {
    if (on) store?.setItem(WIDE_CAMERA_KEY, "1");
    else store?.removeItem(WIDE_CAMERA_KEY);
  } catch {
    // storage blocked: the choice lasts until the page is left
  }
}

export const CAMERAS_KEY = "skilltree.cameras";

export interface CameraChoice {
  on: boolean;
  /** the browser's id of the camera; absent: its default one */
  id?: string;
}
export interface CamerasChoice {
  first: CameraChoice;
  second: CameraChoice;
  /** false: the two aren't combined into a 3D body */
  combine?: false;
}

/** which webcams are used (webcam test page); per browser. The first is on unless only the second is. */
export function loadCameras(store: StorageLike | undefined = storage()): CamerasChoice {
  const one = (v: unknown, on: boolean): CameraChoice => {
    const c = (v && typeof v === "object" ? v : {}) as { on?: unknown; id?: unknown };
    return { on: typeof c.on === "boolean" ? c.on : on, ...(typeof c.id === "string" && c.id ? { id: c.id } : {}) };
  };
  let raw: { first?: unknown; second?: unknown; combine?: unknown } = {};
  try {
    raw = (JSON.parse(store?.getItem(CAMERAS_KEY) ?? "{}") as typeof raw) ?? {};
  } catch {
    // unreadable or blocked: the default
  }
  const c: CamerasChoice = { first: one(raw.first, true), second: one(raw.second, false), ...(raw.combine === false ? { combine: false as const } : {}) };
  if (!c.first.on && !(c.second.on && c.second.id)) c.first.on = true;
  return c;
}

export function saveCameras(c: CamerasChoice, store: StorageLike | undefined = storage()): void {
  try {
    store?.setItem(CAMERAS_KEY, JSON.stringify(c));
  } catch {
    // storage blocked: nothing to remember
  }
}
