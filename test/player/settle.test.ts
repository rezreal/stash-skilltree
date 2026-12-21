import { test } from "node:test";
import assert from "node:assert/strict";
import { calibrationPoints } from "../../src/gaze/calibration.ts";
import { fillsDisplay, sameStage, waitUntilSettled, type Stage } from "../../src/player/settle.ts";

const DISPLAY = { x: -3840, y: 0, width: 3840, height: 2160 };
const OUTER = { width: 3840, height: 2160 };
const windowed: Stage = { left: 0, top: 0, width: 1600, height: 900, display: DISPLAY };
const full: Stage = { ...windowed, width: 3840, height: 2160 };

/** runs the wait against sizes that apply from a given ms on */
async function settle(steps: [number, Stage, { width: number; height: number }][]) {
  let t = 0;
  const at = () => steps.filter(([from]) => from <= t).at(-1)!;
  const value = await waitUntilSettled({
    read: () => at()[1],
    same: sameStage,
    expected: (s) => fillsDisplay(s, at()[2]),
    now: () => t,
    sleep: async (ms) => void (t += ms),
  });
  return { value, t };
}

test("a resize long after requestFullscreen() resolved is waited for", async () => {
  // the old window has the display's shape and holds still for 900 ms
  const { value, t } = await settle([[0, windowed, { width: 1600, height: 1000 }], [900, full, OUTER]]);
  assert.deepEqual(value, full);
  assert.ok(t >= 1150 && t < 1400, String(t));
  assert.deepEqual(calibrationPoints(value!.width, value!.height)[0], { x: 1920, y: 1080 });
});

test("an animated resize counts from its last step", async () => {
  const steps = [0, 200, 400, 600].map((from, i): [number, Stage, typeof OUTER] => [from, { ...windowed, width: 1600 + i * 500 }, OUTER]);
  assert.deepEqual((await settle([...steps, [700, full, OUTER]])).value, full);
});

test("macOS: old size first, then a late animation in uneven steps with pauses", async () => {
  const lg = { x: -2560, y: -320, width: 2560, height: 1440 };
  const at = (width: number, height: number): Stage => ({ left: 0, top: 0, width, height, display: lg });
  const outer = (s: Stage) => ({ width: s.width, height: s.height });
  const last = at(2560, 1440);
  const early = at(1400, 800);
  // the last pause (350 ms) is longer than the quiet time; the display isn't filled yet, so it doesn't count
  const steps: [number, Stage][] = [[0, early], [650, at(1610, 960)], [700, at(1900, 1100)], [800, at(2300, 1310)], [900, at(2560, 1415)], [1250, last]];
  const { value, t } = await settle(steps.map(([from, s]) => [from, s, s === early ? { width: 1400, height: 880 } : outer(s)]));
  assert.deepEqual(value, last);
  assert.ok(t >= 1500 && t < 1700, String(t));
  assert.deepEqual(calibrationPoints(value!.width, value!.height)[0], { x: 1280, y: 720 });
});

test("a window that never fills the display is used after the timeout; one that never holds still is not", async () => {
  const notch: Stage = { ...full, height: 2100 };
  const { value, t } = await settle([[0, notch, OUTER]]);
  assert.deepEqual(value, notch);
  assert.ok(t >= 3000 && t < 3200, String(t));
  let w = 0;
  let now = 0;
  const never = await waitUntilSettled({
    read: () => ({ ...windowed, width: (w += 10) }),
    same: sameStage,
    now: () => now,
    sleep: async (ms) => void (now += ms),
  });
  assert.equal(never, undefined);
});

test("fillsDisplay ignores page zoom and display scaling, not the browser's own bars", () => {
  assert.equal(fillsDisplay({ ...full, width: 2560, height: 1440 }, OUTER), true, "150% zoom");
  assert.equal(fillsDisplay({ ...full, height: 2040 }, OUTER), false, "maximized, with tabs");
  assert.equal(fillsDisplay(windowed, { width: 1600, height: 1000 }), false);
  assert.equal(sameStage(full, { ...full, display: { ...DISPLAY, x: 0 } }), false, "moved to another display");
});
