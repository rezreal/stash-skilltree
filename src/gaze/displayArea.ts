// The tracker's display area: where the display's corners are in mm in the
// tracker's own frame (x right, y up, z towards the viewer, origin at the
// tracker). The tracker computes its [0,1]² gaze on that rectangle, so a
// wrong one makes the gaze useless whatever is calibrated on top. A tracker
// that lost power reports a rectangle of a few mm (upstream's isReset()):
// it isn't set up for any display then.

import { sameDisplay } from "./display.ts";
import type { DisplayCorners, ScreenRect, Point3 } from "./types.ts";

/** below this a side is a reset tracker's placeholder, not a display */
const MIN_SIDE_MM = 50;
const MAX_SIDE_MM = 3000;
/** 32:9 is 3.6 */
const MAX_ASPECT = 4;
/** corners this close are the same: the tracker stores them as fixed point */
const SAME_MM = 0.5;

const sub = (p: Point3, q: Point3): Point3 => ({ x: p.x - q.x, y: p.y - q.y, z: p.z - q.z });
const dot = (p: Point3, q: Point3): number => p.x * q.x + p.y * q.y + p.z * q.z;

export function areaSize(c: DisplayCorners): { width: number; height: number } {
  const w = sub(c.tr, c.tl);
  const h = sub(c.bl, c.tl);
  return { width: Math.hypot(w.x, w.y, w.z), height: Math.hypot(h.x, h.y, h.z) };
}

/** False when the area can't be a display: a few mm (reset tracker), absurd, or not a rectangle. */
export function plausibleArea(c: DisplayCorners): boolean {
  const { width, height } = areaSize(c);
  // written so that NaN fails
  if (!(Math.min(width, height) >= MIN_SIDE_MM && Math.max(width, height) <= MAX_SIDE_MM)) return false;
  if (Math.max(width / height, height / width) > MAX_ASPECT) return false;
  return Math.abs(dot(sub(c.tr, c.tl), sub(c.bl, c.tl))) <= 0.05 * width * height;
}

export function sameArea(a: DisplayCorners, b: DisplayCorners): boolean {
  return (["tl", "tr", "bl"] as const).every((k) => {
    const d = sub(a[k], b[k]);
    return Math.max(Math.abs(d.x), Math.abs(d.y), Math.abs(d.z)) <= SAME_MM;
  });
}

export interface AreaSetup {
  /** the visible picture, mm */
  widthMm: number;
  heightMm: number;
  /** the picture's bottom edge above the tracker's origin */
  gapMm: number;
  /** the tracker's middle right of the picture's middle (negative = left) */
  offsetMm: number;
}

/** 10 mm: upstream's best validated value for a tracker on the lower bezel */
export const DEFAULT_GAP_MM = 10;

/** Corners of a display in the tracker's own plane. */
export function areaFromSetup(s: AreaSetup): DisplayCorners {
  const left = -s.widthMm / 2 - s.offsetMm;
  const top = s.gapMm + s.heightMm;
  return {
    tl: { x: left, y: top, z: 0 },
    tr: { x: left + s.widthMm, y: top, z: 0 },
    bl: { x: left, y: s.gapMm, z: 0 },
  };
}

/** Width and height in mm of a display with this diagonal and pixel shape. */
export function sizeFromDiagonal(inches: number, display: { width: number; height: number }): { widthMm: number; heightMm: number } {
  const perPx = (inches * 25.4) / Math.hypot(display.width, display.height);
  return { widthMm: display.width * perPx, heightMm: display.height * perPx };
}

// --- areas written from the calibration page, per display -----------------------------

export const TOBII_AREAS_KEY = "skilltree.tobiiDisplayAreas";

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SavedArea {
  /** the display (windowDisplay), CSS px on the virtual desktop */
  display: ScreenRect;
  corners: DisplayCorners;
}

const finite = (v: unknown, keys: string[]): boolean =>
  typeof v === "object" && v !== null && keys.every((k) => Number.isFinite((v as Record<string, unknown>)[k]));

export function isCorners(v: unknown): v is DisplayCorners {
  if (typeof v !== "object" || v === null) return false;
  const { tl, tr, bl } = v as Partial<DisplayCorners>;
  return [tl, tr, bl].every((p) => finite(p, ["x", "y", "z"]));
}

function isSavedArea(v: unknown): v is SavedArea {
  if (typeof v !== "object" || v === null) return false;
  const { display, corners } = v as Partial<SavedArea>;
  return finite(display, ["x", "y", "width", "height"]) && isCorners(corners) && plausibleArea(corners);
}

function loadAreas(storage: StorageLike): SavedArea[] {
  try {
    const list: unknown = JSON.parse(storage.getItem(TOBII_AREAS_KEY) ?? "[]");
    return Array.isArray(list) ? list.filter(isSavedArea) : [];
  } catch {
    return [];
  }
}

/** The area last written for this display; implausible or broken entries are ignored. */
export function loadArea(display: ScreenRect, storage: StorageLike | undefined): DisplayCorners | undefined {
  return storage && loadAreas(storage).find((a) => sameDisplay(a.display, display))?.corners;
}

/** False when storage is blocked. */
export function saveArea(display: ScreenRect, corners: DisplayCorners, storage: StorageLike | undefined): boolean {
  if (!storage) return false;
  try {
    const others = loadAreas(storage).filter((a) => !sameDisplay(a.display, display));
    storage.setItem(TOBII_AREAS_KEY, JSON.stringify([{ display, corners }, ...others].slice(0, 10)));
    return true;
  } catch {
    return false;
  }
}
