// Which display the tracker's [0,1]² gaze refers to, as a rect on the
// virtual desktop in the CSS px of window.screenX/Y (the main display starts
// at 0,0; one to its left has a negative x, one above it a negative y).
//
// The browser can't ask the tracker where it is mounted. Until a calibration
// is saved, and while one runs, it is taken to be on the display the browser
// window is on. A saved calibration remembers its display, so moving the
// window elsewhere doesn't move the tracker with it.

import { readWindowGeometry } from "./mapping.ts";
import type { Calibration, ScreenRect, WindowGeometry } from "./types.ts";

/** What we read from window.screen. availLeft/availTop are non-standard but in every desktop browser. */
export interface ScreenLike {
  width: number;
  height: number;
  availWidth?: number;
  availHeight?: number;
  availLeft?: number;
  availTop?: number;
}

/**
 * Start of the display on one axis from its available area, which leaves out
 * the menu bar, taskbar and dock (`reserved` px in all, on an unknown side).
 * An offset those explain belongs to a display starting at 0.
 */
function axisOrigin(avail: number | undefined, reserved: number): number {
  if (avail === undefined || !Number.isFinite(avail)) return 0;
  return avail >= 0 && avail <= reserved ? 0 : avail;
}

/**
 * The display the window is on. Exact in fullscreen, where the window starts
 * at the display's corner; otherwise it can be off by a menu bar, taskbar or
 * dock on a display that doesn't line up with the main one.
 */
export function windowDisplay(
  geo: WindowGeometry = readWindowGeometry(),
  screen: ScreenLike | undefined = globalThis.screen,
): ScreenRect {
  if (screen === undefined) return { x: 0, y: 0, width: 1920, height: 1080 };
  const { width, height } = screen;
  // a fullscreen window that doesn't fill the display (camera notch) doesn't start at its corner
  if (geo.fullscreen && Math.abs(geo.outerWidth - width) <= 1 && Math.abs(geo.outerHeight - height) <= 1) {
    return { x: geo.screenX, y: geo.screenY, width, height };
  }
  return {
    x: axisOrigin(screen.availLeft, width - (screen.availWidth ?? width)),
    y: axisOrigin(screen.availTop, height - (screen.availHeight ?? height)),
    width,
    height,
  };
}

/** The tracked display: the calibration's, else the window's. */
export function trackedDisplay(calibration: Calibration, current: ScreenRect): ScreenRect {
  if (calibration.points === 0) return current;
  // saved before calibrations remembered their display: fitted with the origin taken as 0,0
  return calibration.display ?? { ...current, x: 0, y: 0 };
}

/** Same display, allowing for the menu bar or taskbar windowDisplay can be off by. */
export function sameDisplay(a: ScreenRect, b: ScreenRect): boolean {
  return a.width === b.width && a.height === b.height && Math.abs(a.x - b.x) <= 120 && Math.abs(a.y - b.y) <= 120;
}

/**
 * False when the tracker's own display area has clearly another shape than
 * the display: it is then set up for a different one.
 */
export function displayShapeMatches(mm: { width: number; height: number }, display: { width: number; height: number }): boolean {
  const ratio = mm.width / mm.height / (display.width / display.height);
  return ratio > 0.93 && ratio < 1.07;
}
