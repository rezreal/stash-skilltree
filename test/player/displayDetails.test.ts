import { test } from "node:test";
import assert from "node:assert/strict";
import type { GazeStatus } from "../../src/gaze/types.ts";
import { displayDetails, displayWarning } from "../../src/player/displayDetails.ts";

const LEFT = { x: -1920, y: 0, width: 1920, height: 1080 };
const STATUS: GazeStatus = { kind: "tobii", connection: "connected", device: "Eye Tracker 5", displayMm: { width: 527.4, height: 296.2 } };

test("displayDetails lists the window, the display and the tracker's setup", () => {
  const text = displayDetails({
    geo: { screenX: -1900, screenY: 40, outerWidth: 1200, outerHeight: 800, innerWidth: 1200, innerHeight: 700, devicePixelRatio: 1, fullscreen: false },
    screen: { width: 1920, height: 1080, availWidth: 1920, availHeight: 1055, availLeft: -1920, availTop: 25 },
    display: LEFT,
    status: STATUS,
    gaze: { x: 1.512, y: 0.5 },
  });
  assert.match(text, /^Window: 1200×800 at -1900,40,/m);
  assert.match(text, /^Display used: 1920×1080 at -1920,0$/m);
  assert.match(text, /^Saved calibration's display: none$/m);
  assert.match(text, /^Tracker's display area: 527×296 mm$/m);
  assert.match(text, /: 1\.51, 0\.50$/m);
});

test("displayWarning speaks up only when the shapes clearly differ", () => {
  assert.equal(displayWarning(STATUS, LEFT), undefined);
  assert.equal(displayWarning(undefined, LEFT), undefined);
  assert.match(displayWarning(STATUS, { ...LEFT, width: 1080, height: 1920 })!, /527×296 mm/);
});
