import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { createGazeAttention } from "../../src/gaze/attention.ts";
import type { GazeAttentionResult, GazeAttentionSample } from "../../src/gaze/types.ts";
import {
  allowsSpiralCentre,
  spiralBox,
  spiralCentreRegion,
  spiralRunning,
  wantsSpiralCentre,
  type SpiralVizLike,
} from "../../src/integrations/spiralviz.ts";
import { chooseAttention, judgesCentre } from "../../src/player/gazeView.ts";
import { pointInRegion } from "../../src/prompts/regions.ts";
import type { PromptSpec, VideoBox } from "../../src/prompts/types.ts";
import { calloutAim, placeCallout } from "../../src/session/gazeCallout.ts";

const STATUS = { active: true, sceneId: "7", pulseHz: 5, renderer: "spiral", vr: false };
const viz = (s: unknown = STATUS): SpiralVizLike => ({ status: () => s });
const HD: VideoBox = { left: 0, top: 0, width: 1920, height: 1080, videoWidth: 0, videoHeight: 0 };
const spec = (over: Partial<PromptSpec>): PromptSpec => ({ markerId: "m", check: "action", start: 10, end: 20, title: "", holdSec: 2, ...over });

describe("spiralRunning", () => {
  test("active visuals with a centre, for this scene", () => {
    assert.equal(spiralRunning(viz(), "7"), true);
    assert.equal(spiralRunning(viz({ ...STATUS, renderer: "rings" }), "7"), true);
  });
  test("not without the plugin, switched off, on another scene, MilkDrop, or in its VR player", () => {
    assert.equal(spiralRunning(undefined, "7"), false);
    assert.equal(spiralRunning({}, "7"), false);
    assert.equal(spiralRunning(viz(null), "7"), false);
    assert.equal(spiralRunning({ status: () => { throw new Error("gone"); } }, "7"), false);
    for (const over of [{ active: false }, { sceneId: "8" }, { sceneId: null }, { renderer: "butterchurn" }, { renderer: null }, { vr: true }]) {
      assert.equal(spiralRunning(viz({ ...STATUS, ...over }), "7"), false, JSON.stringify(over));
    }
  });
});

describe("wantsSpiralCentre", () => {
  const at = (videoTime: number | undefined, specs: PromptSpec[], v: SpiralVizLike | undefined = viz()) =>
    wantsSpiralCentre({ viz: v, sceneId: "7", specs, videoTime });

  test("while the spiral runs, also before the video time is known", () => {
    assert.equal(at(5, []), true);
    assert.equal(at(undefined, [spec({ check: "repeat" })]), true);
  });
  test("steps back only during prompts that need the eyes or head elsewhere", () => {
    for (const s of [spec({ check: "gaze", target: "off_screen" }), spec({ check: "gaze", target: "eyes_closed" }), spec({ check: "repeat" }), spec({ action: "eyes_closed" }), spec({ action: "head_down" })]) {
      assert.deepEqual([at(9, [s]), at(12, [s]), at(20, [s])], [true, false, true], `${s.check} ${s.target ?? s.action ?? ""}`);
    }
    assert.equal(allowsSpiralCentre({ check: "action", action: "stroking" }), true);
    assert.equal(at(12, [spec({ action: "still" }), spec({ markerId: "n", check: "say" })]), false);
  });
  test("a spiral starting and ending during a prompt counts from tick to tick", () => {
    let status: unknown = { ...STATUS, active: false };
    const live: SpiralVizLike = { status: () => status };
    const s = [spec({ action: "still" })];
    assert.equal(at(12, s, live), false);
    status = STATUS;
    assert.equal(at(13, s, live), true);
    status = { ...STATUS, active: false };
    assert.equal(at(14, s, live), false);
  });
});

describe("spiralCentreRegion", () => {
  test("screen_center plus the attention margin", () => {
    assert.deepEqual(spiralCentreRegion(HD), { kind: "ellipse", cx: 960, cy: 540, rx: 320, ry: 215 });
  });
  test("a letterboxed picture in a player off the window's centre: centred and sized by the picture", () => {
    // 4:3 in a 16:9 box: the picture is 800x600 at x = 100 + 133.3
    const r = spiralCentreRegion({ left: 100, top: 50, width: 1066, height: 600, videoWidth: 640, videoHeight: 480 })!;
    assert.deepEqual([r.cx, r.cy, r.rx, r.ry], [633, 350, 180, 155]);
  });
  test("nothing without a size", () => {
    assert.equal(spiralCentreRegion({ ...HD, width: 0 }), undefined);
  });
  test("spiralBox: the visuals' stage, else the video", () => {
    const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height, right: left + width, bottom: top + height });
    const video = { getBoundingClientRect: () => rect(0, 10, 400, 300), videoWidth: 640, videoHeight: 360 } as unknown as HTMLVideoElement;
    const withStage = (r: ReturnType<typeof rect>) => ({ querySelector: () => ({ getBoundingClientRect: () => r }) }) as unknown as Element;
    assert.deepEqual(spiralBox(withStage(rect(5, 6, 800, 450)), video), { left: 5, top: 6, width: 800, height: 450, videoWidth: 0, videoHeight: 0 });
    const fallback = { left: 0, top: 10, width: 400, height: 300, videoWidth: 640, videoHeight: 360 };
    assert.deepEqual(spiralBox(withStage(rect(0, 0, 0, 0)), video), fallback);
    assert.equal(spiralBox(null, null), undefined);
  });
});

describe("attention at the spiral's centre", () => {
  const region = spiralCentreRegion(HD)!;
  const CENTRE = { x: 960, y: 540 };
  const SIDE = { x: 1500, y: 540 };
  /** samples every 10 ms up to `now`; the gaze at a time, undefined = no gaze */
  function judge(gazeAt: (t: number) => { x: number; y: number } | undefined, now = 1000): { centre: GazeAttentionResult; whole: GazeAttentionResult } {
    const att = createGazeAttention();
    for (let t = 0; t <= now; t += 10) {
      const point = gazeAt(t);
      const s: GazeAttentionSample = point ? { t, valid: true, point } : { t, valid: false };
      att.push(s);
    }
    return {
      centre: att.attending((p) => pointInRegion(p, region), now),
      whole: att.attending({ left: 0, top: 0, right: 1920, bottom: 1080 }, now),
    };
  }

  test("at the centre", () => {
    assert.deepEqual(judge(() => CENTRE).centre, { attending: true, reason: "inside", insideShare: 1 });
  });
  test("elsewhere on the video: fails only while the spiral narrows the field", () => {
    const r = judge(() => SIDE);
    assert.equal(r.centre.attending, false);
    assert.equal(r.centre.reason, "outside");
    assert.equal(r.whole.attending, true);
  });
  test("a short glance away and a blink pass", () => {
    assert.equal(judge((t) => (t >= 700 && t < 900 ? SIDE : CENTRE)).centre.attending, true);
    assert.equal(judge((t) => (t >= 700 && t < 900 ? undefined : CENTRE)).centre.attending, true);
  });
  test("lost eyes give the same verdict and reason as without a spiral", () => {
    const r = judge((t) => (t < 400 ? CENTRE : undefined));
    assert.equal(r.centre.reason, "no-gaze");
    assert.deepEqual(r.centre, r.whole);
  });
});

describe("gaze sources", () => {
  test("tracker and mouse judge the centre, head gaze doesn't", () => {
    assert.equal(judgesCentre({ kind: "tobii" }), true);
    assert.equal(judgesCentre({ kind: "mouse" }), true);
    assert.equal(judgesCentre({ kind: "webxr", signal: "head" }), false);
    assert.equal(judgesCentre({ kind: "webxr", signal: "eyes" }), false);
  });
  test("no gaze source: the stand-in decides, nothing about the centre", () => {
    assert.deepEqual(chooseAttention({ selected: false, fallback: true }), { attending: true, source: "fallback", trackerDown: false });
  });
});

test("the callout beside the region never covers the centre", () => {
  const aim = calloutAim("screen_center", spiralCentreRegion(HD));
  assert.ok(typeof aim === "object" && "left" in aim);
  const bounds = { left: 0, top: 0, right: 1920, bottom: 1080 };
  for (const point of [{ x: aim.left - 1, y: 540 }, { x: aim.right + 1, y: 540 }, { x: 960, y: aim.top - 1 }, { x: 960, y: aim.bottom + 1 }]) {
    const size = { width: 280, height: 84 };
    const p = placeCallout({ point, target: aim, bounds, size });
    const covers = p.left < 960 && p.left + size.width > 960 && p.top < 540 && p.top + size.height > 540;
    assert.equal(covers, false, JSON.stringify(point));
  }
});
