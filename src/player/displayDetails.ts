// The "Display details" text of the calibration screen: what the browser
// says about the display and what the tracker is set up for, to tell a wrong
// window position from a tracker set up for another display.
import type { GazeStatus, ScreenRect, ViewportPoint, WindowGeometry } from "../gaze/types.ts";
import { displayShapeMatches, type ScreenLike } from "../gaze/index.ts";
import { cornersText, sizeText } from "./displaySetup.ts";

export interface DisplayDetailsInput {
  geo: WindowGeometry;
  screen: ScreenLike;
  /** the display the window is on (windowDisplay) */
  display: ScreenRect;
  /** the display of the saved calibration */
  calibrated?: ScreenRect;
  status?: GazeStatus;
  /** the last gaze in the tracker's [0,1]² */
  gaze?: ViewportPoint;
}

const rectText = (r: ScreenRect) => `${r.width}×${r.height} at ${r.x},${r.y}`;

export function displayDetails(i: DisplayDetailsInput): string {
  const { geo, screen, display, status, gaze } = i;
  const area = status?.displayArea;
  return [
    `Window: ${geo.outerWidth}×${geo.outerHeight} at ${geo.screenX},${geo.screenY}, inside ${geo.innerWidth}×${geo.innerHeight}, pixel ratio ${geo.devicePixelRatio}`,
    `Screen: ${screen.width}×${screen.height}, available ${screen.availWidth}×${screen.availHeight} at ${screen.availLeft},${screen.availTop}`,
    `Display used: ${rectText(display)}`,
    `Saved calibration's display: ${i.calibrated ? rectText(i.calibrated) : "none"}`,
    `Tracker: ${status?.device ?? "unknown"}`,
    `Tracker's display area: ${area ? `${sizeText(area)}${status?.displayUnset ? " (not set up)" : ""}` : "not reported"}`,
    `Its corners (x, y, z in mm): ${area ? cornersText(area) : "not reported"}`,
    `Gaze on that area (0 to 1): ${gaze ? `${gaze.x.toFixed(2)}, ${gaze.y.toFixed(2)}` : "none"}`,
  ].join("\n");
}

/** a warning when the tracker isn't set up, or clearly for another display than the window's */
export function displayWarning(status: GazeStatus | undefined, display: ScreenRect): string | undefined {
  if (status?.displayUnset) {
    return (
      "The tracker isn't set up for a display, so it can't tell where you look. It forgets its setup when it is unplugged. " +
      "Set it up for this display below, then calibrate."
    );
  }
  const mm = status?.displayMm;
  if (!mm || displayShapeMatches(mm, display)) return undefined;
  return (
    `The tracker is set up for a ${Math.round(mm.width)}×${Math.round(mm.height)} mm display, which has another shape than this one. ` +
    "Set it up for this display below, or move the window to the display it is set up for."
  );
}
