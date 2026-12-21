// The form that sets the tracker's display area, as text fields -> corners.
// Pure; TrackerSetup.tsx renders it.
import type { DisplayCorners, Point3 } from "../gaze/types.ts";
import { DEFAULT_GAP_MM, areaFromSetup, areaSize, displayShapeMatches, plausibleArea, sizeFromDiagonal } from "../gaze/index.ts";

export interface SetupFields {
  widthMm: string;
  heightMm: string;
  /** fills in width and height */
  diagonalIn: string;
  gapMm: string;
  offsetMm: string;
}

type Size = { width: number; height: number };

const show = (n: number) => String(Math.round(n * 10) / 10);

function num(s: string): number {
  return s.trim() === "" ? Number.NaN : Number(s.trim().replace(",", "."));
}

/** The form's start: what the tracker holds when that is a display of this shape, else empty. */
export function initialFields(area: DisplayCorners | undefined, display: Size): SetupFields {
  const empty: SetupFields = { widthMm: "", heightMm: "", diagonalIn: "", gapMm: String(DEFAULT_GAP_MM), offsetMm: "0" };
  if (!area || !plausibleArea(area) || !displayShapeMatches(areaSize(area), display)) return empty;
  const { width, height } = areaSize(area);
  return { ...empty, widthMm: show(width), heightMm: show(height), gapMm: show(area.bl.y), offsetMm: show(-(area.tl.x + area.tr.x) / 2 + 0) };
}

/** `diagonalIn` typed: width and height follow from the display's shape. */
export function withDiagonal(f: SetupFields, diagonalIn: string, display: Size): SetupFields {
  const inches = num(diagonalIn);
  if (!(inches > 0)) return { ...f, diagonalIn };
  const { widthMm, heightMm } = sizeFromDiagonal(inches, display);
  return { ...f, diagonalIn, widthMm: show(widthMm), heightMm: show(heightMm) };
}

export type SetupResult = { corners: DisplayCorners; warning?: string } | { error: string };

export function readSetup(f: SetupFields, display: Size): SetupResult {
  const widthMm = num(f.widthMm);
  const heightMm = num(f.heightMm);
  const gapMm = num(f.gapMm);
  const offsetMm = num(f.offsetMm);
  if (![widthMm, heightMm].every(Number.isFinite)) return { error: "Enter the picture's width and height in mm." };
  if (![gapMm, offsetMm].every(Number.isFinite)) return { error: "Enter the tracker's position as numbers in mm." };
  if (widthMm < 100 || heightMm < 100) return { error: "That is too small for a display. Are the values in mm?" };
  if (Math.abs(gapMm) > 500 || Math.abs(offsetMm) > widthMm / 2) return { error: "The tracker has to be close to the display, in front of it." };
  const corners = areaFromSetup({ widthMm, heightMm, gapMm, offsetMm });
  if (!plausibleArea(corners)) return { error: "These values can't be a display. Are they in mm?" };
  if (displayShapeMatches({ width: widthMm, height: heightMm }, display)) return { corners };
  return { corners, warning: `This display is ${display.width}×${display.height} px, which has another shape than ${show(widthMm)}×${show(heightMm)} mm.` };
}

const point = (p: Point3) => `${show(p.x)}, ${show(p.y)}, ${show(p.z)}`;

/** "600×340 mm" */
export function sizeText(c: DisplayCorners): string {
  const { width, height } = areaSize(c);
  return `${show(width)}×${show(height)} mm`;
}

/** what to report when a write didn't take: the reason and the raw values on both sides */
export function writeFailure(i: { reason: string; tracker?: string; sent: DisplayCorners; before?: DisplayCorners; held?: DisplayCorners }): string {
  const raw = (c: DisplayCorners | undefined) => (c ? `${sizeText(c)}, ${cornersText(c)}` : "not reported");
  return [
    `Tracker: ${i.tracker ?? "unknown"}`,
    `Reason: ${i.reason}`,
    `Written: ${raw(i.sent)}`,
    `Before: ${raw(i.before)}`,
    `Now held: ${raw(i.held)}`,
  ].join("\n");
}

/** the raw corners, x, y, z in mm */
export function cornersText(c: DisplayCorners): string {
  return `top left ${point(c.tl)} · top right ${point(c.tr)} · bottom left ${point(c.bl)}`;
}
