// Calibration on displays other than the main one: the whole path from the
// dot to the tracker's [0,1]² and from a tracker sample back to the viewport.
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { calibrationPoints, parseCalibration, serializeCalibration } from "../../src/gaze/calibration.ts";
import { displayShapeMatches, sameDisplay, trackedDisplay, windowDisplay } from "../../src/gaze/display.ts";
import { readWindowGeometry } from "../../src/gaze/mapping.ts";
import { createTobiiSource, type TobiiSdk, type UsbLike } from "../../src/gaze/tobii.ts";
import { IDENTITY_CALIBRATION, type Calibration, type GazeSample, type WindowGeometry } from "../../src/gaze/types.ts";
import { deviceTarget, mapGazeSample, monitorSize } from "../../src/player/gazeGeometry.ts";

interface Display {
  left: number;
  top: number;
  width: number;
  height: number;
  dpr: number;
}

const DISPLAYS: Record<string, Display> = {
  main: { left: 0, top: 0, width: 1920, height: 1080, dpr: 1 },
  "left of main": { left: -1920, top: 0, width: 1920, height: 1080, dpr: 1 },
  "left, other size and dpr, lower": { left: -1280, top: 200, width: 1280, height: 720, dpr: 2 },
  "right of main": { left: 1920, top: 0, width: 2560, height: 1440, dpr: 1.5 },
  // a 27" 4K display at scale 2 on a Mac, not aligned with the main one
  "left of a MacBook, scale 2, higher": { left: -2560, top: -320, width: 2560, height: 1440, dpr: 2 },
  "above main": { left: 0, top: -1080, width: 1920, height: 1080, dpr: 1 },
};

const GLOBALS = ["screen", "devicePixelRatio", "window", "document"] as const;
const saved = GLOBALS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)] as const);

afterEach(() => {
  for (const [k, d] of saved) {
    if (d) Object.defineProperty(globalThis, k, d);
    else delete (globalThis as Record<string, unknown>)[k];
  }
});

/** the browser fullscreen on `d`, as window and window.screen report it */
function fullscreenOn(d: Display) {
  const screen = { width: d.width, height: d.height, availWidth: d.width, availHeight: d.height, availLeft: d.left, availTop: d.top };
  const window = {
    screenX: d.left,
    screenY: d.top,
    outerWidth: d.width,
    outerHeight: d.height,
    innerWidth: d.width,
    innerHeight: d.height,
    devicePixelRatio: d.dpr,
    screen,
  };
  const doc = { fullscreenElement: {} };
  for (const [k, value] of Object.entries({ screen, devicePixelRatio: d.dpr, window, document: doc })) {
    Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  }
  return { screen, geo: readWindowGeometry(window, doc) };
}

async function connectedTracker() {
  let emit: (s: object) => void = () => undefined;
  const fake = {
    displayArea: null,
    subscribeToGaze(l: (s: object) => void) {
      emit = l;
      return () => undefined;
    },
    close: async () => undefined,
  };
  const device = { vendorId: 0x2104, productId: 0x0127 };
  const source = createTobiiSource({
    usb: { getDevices: async () => [device], addEventListener() {}, removeEventListener() {} } as unknown as UsbLike,
    sdk: { Tobii: { fromUsb: async () => fake } } as unknown as TobiiSdk,
    storage: null,
  });
  await source.connect();
  return { source, look: (x: number, y: number) => emit({ validity_L: 0, validity_R: 0, gaze_point_2d_norm: { x, y } }) };
}

function near(a: { x: number; y: number }, b: { x: number; y: number }): void {
  assert.ok(Math.hypot(a.x - b.x, a.y - b.y) < 1e-6, `${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

describe("the tracker on the display the browser is on", () => {
  for (const [name, d] of Object.entries(DISPLAYS)) {
    it(`gives the tracker each dot's place on its display: ${name}`, async () => {
      const { screen, geo } = fullscreenOn(d);
      const { source } = await connectedTracker();
      const rect = source.status().screen;
      const monitor = monitorSize(rect, screen, geo.devicePixelRatio);
      for (const p of calibrationPoints(d.width, d.height)) {
        near(deviceTarget(p, geo, monitor, rect), { x: p.x / d.width, y: p.y / d.height });
      }
    });

    it(`maps gaze back onto the dot: ${name}`, async () => {
      const { geo } = fullscreenOn(d);
      const { source, look } = await connectedTracker();
      const samples: GazeSample[] = [];
      source.onSample((s) => samples.push(s));
      for (const p of calibrationPoints(d.width, d.height)) {
        look(p.x / d.width, p.y / d.height);
        near(mapGazeSample(samples.at(-1)!, geo, IDENTITY_CALIBRATION, source.status().screen).raw!, p);
      }
    });
  }
});

const WINDOWED: WindowGeometry = {
  screenX: -1800,
  screenY: 100,
  outerWidth: 1200,
  outerHeight: 800,
  innerWidth: 1200,
  innerHeight: 700,
  devicePixelRatio: 1,
  fullscreen: false,
};
const LEFT = { x: -1920, y: 0, width: 1920, height: 1080 };
const MAIN = { x: 0, y: 0, width: 1920, height: 1080 };

describe("windowDisplay", () => {
  const size = { width: 1920, height: 1080 };
  it("finds a left display from a window anywhere on it", () => {
    assert.deepEqual(windowDisplay(WINDOWED, { ...size, availWidth: 1920, availHeight: 1055, availLeft: -1920, availTop: 25 }), LEFT);
  });
  it("doesn't take a menu bar or a dock on the main display for an offset", () => {
    assert.deepEqual(windowDisplay(WINDOWED, { ...size, availWidth: 1850, availHeight: 1055, availLeft: 70, availTop: 25 }), MAIN);
  });
  it("uses the window's corner in fullscreen, unless the window doesn't fill the display", () => {
    const bar = { ...size, availWidth: 1920, availHeight: 1055, availLeft: -1920, availTop: -175 };
    const full = { ...WINDOWED, fullscreen: true, screenX: -1920, screenY: -200, outerWidth: 1920, outerHeight: 1080 };
    assert.deepEqual(windowDisplay(full, bar), { ...LEFT, y: -200 });
    const notch = { ...full, screenX: 0, screenY: 32, outerHeight: 1048 };
    assert.deepEqual(windowDisplay(notch, { ...size, availWidth: 1920, availHeight: 1048, availLeft: 0, availTop: 32 }), MAIN);
  });
  it("finds the same display from a window under the menu bar and in fullscreen", () => {
    const uhd = { width: 2560, height: 1440, availWidth: 2560, availHeight: 1415, availLeft: -2560, availTop: -295 };
    const inWindow = windowDisplay({ ...WINDOWED, screenX: -2400, screenY: -200 }, uhd);
    const full = windowDisplay({ ...WINDOWED, fullscreen: true, screenX: -2560, screenY: -320, outerWidth: 2560, outerHeight: 1440 }, uhd);
    assert.deepEqual(full, { x: -2560, y: -320, width: 2560, height: 1440 });
    assert.equal(sameDisplay(inWindow, full), true, "an area saved from the window is found again");
  });
  it("falls back to the main display without availLeft/availTop", () => {
    assert.deepEqual(windowDisplay(WINDOWED, size), MAIN);
  });
});

describe("the display of a saved calibration", () => {
  const measured: Calibration = { ...IDENTITY_CALIBRATION, points: 9, display: MAIN };

  it("keeps the tracker on it when the window moves to another display", () => {
    assert.deepEqual(trackedDisplay(measured, LEFT), MAIN);
    // gaze at the middle of the main display is not on the window on the left one
    const p = mapGazeSample({ t: 0, x: 960, y: 540, valid: true }, WINDOWED, measured, trackedDisplay(measured, LEFT)).point!;
    assert.ok(p.x > WINDOWED.innerWidth, String(p.x));
  });
  it("is the window's display without a calibration", () => {
    assert.deepEqual(trackedDisplay(IDENTITY_CALIBRATION, LEFT), LEFT);
  });
  it("leaves corrections saved without a display as they were: origin 0,0", () => {
    assert.deepEqual(trackedDisplay({ ...measured, display: undefined }, LEFT), MAIN);
  });
  it("is stored with it; a broken one is rejected", () => {
    const c = { ...measured, display: LEFT };
    assert.deepEqual(parseCalibration(serializeCalibration(c)), c);
    assert.equal(parseCalibration(JSON.stringify({ ...c, display: { x: 0 } })), undefined);
  });
  it("sameDisplay allows for a menu bar, not for a neighbour", () => {
    assert.equal(sameDisplay(LEFT, { ...LEFT, y: 25 }), true);
    assert.equal(sameDisplay(LEFT, MAIN), false);
  });
});

it("reports a changed display before the samples mapped with it", async () => {
  fullscreenOn(DISPLAYS.main!);
  const { source, look } = await connectedTracker();
  look(0.5, 0.5);
  let screenX: number | undefined;
  const seen: (number | undefined)[] = [];
  source.onStatus((s) => (screenX = s.screen?.x));
  source.onSample(() => seen.push(screenX));
  fullscreenOn(DISPLAYS["left of main"]!);
  look(0.5, 0.5);
  assert.deepEqual(seen, [-1920]);
});

it("displayShapeMatches tells a 16:9 area from an ultrawide or portrait display", () => {
  assert.equal(displayShapeMatches({ width: 527, height: 296 }, MAIN), true);
  assert.equal(displayShapeMatches({ width: 527, height: 296 }, { width: 3440, height: 1440 }), false);
  assert.equal(displayShapeMatches({ width: 527, height: 296 }, { width: 1080, height: 1920 }), false);
});
