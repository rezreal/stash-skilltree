import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ACTION_HINTS, createActionCheck } from "../../src/prompts/actionCheck.ts";
import {
  calibrateStroke,
  createStrokeTracker,
  FRAMING_HINTS,
  HANDS_OFF,
  parseStrokeCalibration,
  strokeFraming,
  wristRel,
  type PoseSample,
} from "../../src/prompts/stroke.ts";
import { createPointSteadier } from "../../src/perception/steady.ts";
import type { NormPoint } from "../../src/prompts/types.ts";
import { pose, spec } from "./fixtures.ts";

// seated, facing a 4:3 webcam: shoulders 0.2 apart (shoulder width 0.267), hip midpoint (0.5, 0.7)
type Over = Parameters<typeof pose>[0];
const SEATED: Over = {
  nose: [0.5, 0.15],
  leftShoulder: [0.6, 0.3],
  rightShoulder: [0.4, 0.3],
  leftHip: [0.58, 0.7],
  rightHip: [0.42, 0.7],
  leftWrist: [0.62, 0.75],
  rightWrist: [0.5, 0.72],
};
const at = (over: Over = {}): NormPoint[] => pose({ ...SEATED, ...over });
/** the right wrist stroking: +-amp (normalized frame height) around y 0.72 at hz */
const stroke = (t: number, hz = 2, amp = 0.04): NormPoint[] => at({ rightWrist: [0.5, 0.72 + amp * Math.sin((2 * Math.PI * hz * t) / 1000)] });
/** both hands well to the sides */
const AWAY: Over = { leftWrist: [0.8, 0.65], rightWrist: [0.2, 0.65] };
const STEP = 66; // 15 Hz, the action rate

function samples(from: number, to: number, f: (t: number) => NormPoint[]): PoseSample[] {
  const out: PoseSample[] = [];
  for (let t = from; t < to; t += STEP) out.push({ t, pose: f(t), aspect: 4 / 3 });
  return out;
}

describe("framing and body-relative wrists", () => {
  it("names the first thing missing", () => {
    assert.deepEqual(strokeFraming(undefined), { ok: false, hint: FRAMING_HINTS.notInView });
    assert.equal(strokeFraming(at({ leftShoulder: [0.6, 0.3, 0.1] })).hint, FRAMING_HINTS.shoulders);
    assert.equal(strokeFraming(at({ leftHip: [0.58, 0.7, 0.1] })).hint, FRAMING_HINTS.hips);
    assert.equal(strokeFraming(at({ leftWrist: [0.6, 0.7, 0.1], rightWrist: [0.5, 0.7, 0.1] })).hint, FRAMING_HINTS.hands);
    assert.deepEqual(strokeFraming(at()), { ok: true });
  });

  it("places a wrist relative to the hips, in 0.65 torso lengths", () => {
    const p = wristRel(at({ rightWrist: [0.5, 0.7 + (0.65 * 0.4) / 2] }), "right")!;
    assert.ok(Math.abs(p.x) < 1e-3 && Math.abs(p.y - 0.5) < 1e-3, JSON.stringify(p));
    assert.equal(wristRel(at({ leftHip: [0.58, 0.7, 0.1] }), "right"), undefined);
  });
});

describe("createStrokeTracker", () => {
  it("stroking holds while swings keep coming, and stops after a pause", () => {
    const tr = createStrokeTracker();
    const states: string[] = [];
    for (let t = 0; t < 2000; t += STEP) states.push(tr.push(t, stroke(t)));
    assert.equal(states[states.length - 1], "in");
    assert.ok(states.slice(-10).every((s) => s === "in"));
    const rate = tr.ratePerMin(2000)!;
    assert.ok(Math.abs(rate - 120) < 20, `rate ${rate}`);
    let s = "";
    for (let t = 2000; t < 3500; t += STEP) s = tr.push(t, at());
    assert.equal(s, "out", "1.5 s without a swing");
  });

  it("tells the speed from slow to fast, with jittery points", () => {
    // the same noise every run
    let seed = 1;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.012;
    for (const [fps, speeds] of [
      [15, [0.7, 1, 1.5, 2, 3, 4]],
      [8, [0.7, 1, 1.5, 2]],
    ] as const) {
      for (const hz of speeds) {
        const tr = createStrokeTracker();
        const seen: number[] = [];
        for (let t = 0; t < 10_000; t += 1000 / fps) {
          const y = 0.72 + 0.05 * Math.sin((2 * Math.PI * hz * t) / 1000) + noise();
          tr.push(t, at({ rightWrist: [0.5 + noise(), y] }));
          if (t > 5000) seen.push(tr.ratePerMin(t) ?? 0);
        }
        const mid = seen.sort((a, b) => a - b)[seen.length >> 1]!;
        assert.ok(Math.abs(mid - 60 * hz) <= 0.08 * 60 * hz, `${fps} fps, ${60 * hz}/min: ${mid.toFixed(0)}`);
      }
    }
  });

  it("the speed follows a change of pace, and needs a stroke and a half", () => {
    const tr = createStrokeTracker();
    tr.push(0, at());
    assert.equal(tr.ratePerMin(0), undefined);
    let phase = 0;
    for (let t = 0; t < 9000; t += STEP) {
      phase += (2 * Math.PI * (t < 6000 ? 1 : 2.5) * STEP) / 1000;
      tr.push(t, at({ rightWrist: [0.5, 0.72 + 0.05 * Math.sin(phase)] }));
    }
    assert.ok(Math.abs(tr.ratePerMin(9000)! - 150) < 15, `3 s after speeding up: ${tr.ratePerMin(9000)}`);
  });

  it("a hand moving outside the lap zone isn't stroking", () => {
    const tr = createStrokeTracker();
    let s = "";
    // waving at face height
    for (let t = 0; t < 2000; t += STEP) s = tr.push(t, at({ rightWrist: [0.5, 0.2 + 0.04 * Math.sin((2 * Math.PI * 2 * t) / 1000)], leftWrist: [0.62, 0.75] }));
    assert.equal(s, "out");
  });

  it("small jitter is no stroke", () => {
    const tr = createStrokeTracker();
    let s = "";
    for (let t = 0; t < 3000; t += STEP) s = tr.push(t, stroke(t, 3, 0.005));
    assert.equal(s, "out");
  });

  it("unknown with a framing hint when the lap isn't in view", () => {
    const tr = createStrokeTracker();
    assert.equal(tr.push(0, at({ leftHip: [0.58, 0.7, 0.1], rightHip: [0.42, 0.7, 0.1] })), "unknown");
    assert.equal(tr.hint, FRAMING_HINTS.hips);
    assert.equal(tr.push(66, at()), "out");
    assert.equal(tr.hint, undefined);
  });

  it("after calibrating one hand, the other still counts", () => {
    const tr = createStrokeTracker({ v: 1, hand: "left", cx: 0.2, cy: 0.1, amplitude: 0.3, rateHz: 2, savedAt: "" });
    let s = "";
    for (let t = 0; t < 2000; t += STEP) s = tr.push(t, stroke(t)); // the right hand strokes
    assert.equal(s, "in");
  });

  const wave = (t: number, hz = 2) => Math.sin((2 * Math.PI * hz * t) / 1000);
  const run = (f: (t: number) => NormPoint[]) => {
    const tr = createStrokeTracker();
    let s = "";
    for (let t = 0; t < 2500; t += STEP) s = tr.push(t, f(t));
    return s;
  };

  it("follows the body axis of someone lying across the picture", () => {
    // head left, hips right; the body axis is the picture's x
    const lying = (x: number, y: number) =>
      at({ leftShoulder: [0.3, 0.4], rightShoulder: [0.3, 0.65], leftHip: [0.6, 0.45], rightHip: [0.6, 0.6], leftWrist: [0.45, 0.4], rightWrist: [x, y] });
    assert.equal(run((t) => lying(0.62 + 0.04 * wave(t), 0.52)), "in", "along the body");
    assert.equal(run((t) => lying(0.62, 0.52 + 0.05 * wave(t))), "out", "across it");
  });

  it("from the front, sideways movement at the lap is no stroke", () => {
    assert.equal(run((t) => at({ rightWrist: [0.5 + 0.05 * wave(t), 0.72] })), "out");
  });

  // seen from the side: the shoulders nearly on top of each other, facing right
  const profile = (x: number, y: number) =>
    at({ leftShoulder: [0.41, 0.3], rightShoulder: [0.39, 0.3], leftHip: [0.41, 0.7], rightHip: [0.39, 0.7], leftWrist: [0.42, 0.5], rightWrist: [x, y] });

  it("from the side, outward and up-and-down movement both count, near the crotch only", () => {
    assert.equal(run((t) => profile(0.5 + 0.04 * wave(t), 0.7)), "in", "outward");
    assert.equal(run((t) => profile(0.5, 0.7 + 0.05 * wave(t))), "in", "along the body");
    assert.equal(run((t) => profile(0.5 + 0.04 * wave(t), 0.4)), "out", "at the chest");
    assert.equal(run(() => profile(0.5, 0.7)), "out", "resting");
  });

  it("has nothing to do with the shoulders' width", () => {
    const hunched = { leftShoulder: [0.53, 0.3], rightShoulder: [0.47, 0.3] } as const;
    const broad = { leftShoulder: [0.7, 0.3], rightShoulder: [0.3, 0.3] } as const;
    const rel = [hunched, broad].map((s) => wristRel(at(s), "right"));
    assert.deepEqual(rel[0], rel[1]);
    for (const s of [hunched, broad]) assert.equal(run((t) => at({ ...s, rightWrist: [0.5, 0.72 + 0.04 * wave(t)] })), "in");
  });

  it("rocking the whole body is no stroke", () => {
    const rock = (t: number) => at().map((p) => ({ ...p, y: p.y + 0.05 * wave(t, 1) }));
    assert.equal(run(rock), "out");
  });
});

describe("strokes with the fingers", () => {
  /** a hand-model hand hanging from a wrist, its fingers `dy` further down */
  const hand = (x: number, y: number, dy: number): NormPoint[] =>
    Array.from({ length: 21 }, (_, i) => ({ x: x + 0.004 * (i % 4), y: y + (i === 0 ? 0 : 0.05 + ((i - 1) % 4) * 0.01 + dy) }));
  /** the wrist rests, the fingers stroke */
  const fingers = (t: number, hz = 2) => 0.025 * Math.sin((2 * Math.PI * hz * t) / 1000);
  const REST: Over = { leftWrist: [0.8, 0.65], rightWrist: [0.5, 0.66] };

  it("count while the wrist rests, for either hand and in any order", () => {
    for (const side of ["leftWrist", "rightWrist"] as const) {
      const tr = createStrokeTracker();
      const still = createStrokeTracker();
      let s = "";
      let wristOnly = "";
      for (let t = 0; t < 3000; t += STEP) {
        const p = at({ ...AWAY, [side]: [0.5, 0.66] });
        const other = hand(side === "leftWrist" ? 0.2 : 0.8, 0.65, 0);
        s = tr.push(t, p, 4 / 3, undefined, (t / STEP) % 2 ? [other, hand(0.5, 0.66, fingers(t))] : [hand(0.5, 0.66, fingers(t)), other]);
        wristOnly = still.push(t, p, 4 / 3);
      }
      assert.equal(s, "in", side);
      assert.equal(wristOnly, "out", side);
      assert.ok(Math.abs(tr.ratePerMin(3000)! - 120) < 20, `rate ${tr.ratePerMin(3000)}`);
    }
  });

  it("resting fingers with jitter don't", () => {
    let seed = 3;
    const n = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.01;
    const tr = createStrokeTracker();
    for (let t = 0; t < 8000; t += STEP) assert.notEqual(tr.push(t, at(REST), 4 / 3, undefined, [hand(0.5, 0.66, 0).map((p) => ({ x: p.x + n(), y: p.y + n() }))]), "in");
  });

  it("the pose's index knuckle counts when the hand model finds nothing", () => {
    const tr = createStrokeTracker();
    let s = "";
    for (let t = 0; t < 3000; t += STEP) s = tr.push(t, at({ ...REST, rightIndex: [0.5, 0.72 + fingers(t)] }), 4 / 3, undefined, []);
    assert.equal(s, "in");
  });

  it("another person's hand far from both wrists doesn't", () => {
    const tr = createStrokeTracker();
    for (let t = 0; t < 3000; t += STEP) assert.notEqual(tr.push(t, at({ leftWrist: [0.9, 0.3], rightWrist: [0.1, 0.3] }), 4 / 3, undefined, [hand(0.5, 0.66, fingers(t))]), "in");
  });

  it("calibrate from the fingers, or the wrist when it takes part", () => {
    const make = (from: number, to: number, y: (t: number) => number, dy: (t: number) => number): PoseSample[] =>
      samples(from, to, (t) => at({ ...REST, rightWrist: [0.5, y(t)] })).map((s) => ({ ...s, hands: [hand(0.5, y(s.t), dy(s.t))] }));
    const still = () => 0.66;
    const r = calibrateStroke(make(0, 5000, still, fingers), make(5000, 8000, still, () => 0), "");
    assert.ok(r.ok, r.ok ? "" : r.problem);
    assert.equal(r.calibration.hand, "right");
    assert.ok(Math.abs(r.calibration.rateHz - 2) < 0.2);
    // whole hand: the zone is centred on the wrist, not the fingers
    const whole = calibrateStroke(make(0, 5000, (t) => 0.66 + fingers(t), () => 0), make(5000, 8000, still, () => 0), "");
    assert.ok(whole.ok);
    assert.ok(Math.abs(whole.calibration.cy - (0.66 - 0.7) / 0.26) < 0.05, `cy ${whole.calibration.cy}`);
  });
});

describe("after a calibration", () => {
  const cal = (cx: number, amplitude: number) => ({ v: 1 as const, hand: "left" as const, cx, cy: 0.08, amplitude, rateHz: 2, savedAt: "" });
  const strokes = (tr: ReturnType<typeof createStrokeTracker>, hand: "leftWrist" | "rightWrist", x: number): string => {
    let s = "";
    for (let t = 0; t < 3000; t += STEP) s = tr.push(t, at({ ...AWAY, [hand]: [x, 0.72 + 0.03 * Math.sin((2 * Math.PI * 2 * t) / 1000)] }));
    return s;
  };

  it("either hand counts, also with the camera at an angle, where both stroke beside the hips", () => {
    // x 0.68: 0.92 units beside the hip midpoint
    for (const x of [0.5, 0.6, 0.68]) {
      const cx = ((x - 0.5) * (4 / 3)) / 0.26;
      for (const hand of ["leftWrist", "rightWrist"] as const) assert.equal(strokes(createStrokeTracker(cal(cx, 0.2)), hand, x), "in", `${hand} at ${x}`);
      assert.equal(strokes(createStrokeTracker(cal(cx, 0.2)), "rightWrist", 1 - x), "in", "mirrored");
    }
  });

  it("a calibration that came out far too big doesn't hide normal strokes", () => {
    assert.equal(strokes(createStrokeTracker(cal(0, 1.2)), "leftWrist", 0.5), "in");
  });
});

describe("calibrateStroke", () => {
  it("measures the stroke itself, not the hand's way to the lap, at every pace", () => {
    for (const hz of [1, 2, 3]) {
      for (const reachMs of [0, 700, 1200]) {
        const steady = createPointSteadier();
        const at_ = (t: number): NormPoint[] => {
          const k = reachMs ? Math.min(1, t / reachMs) : 1;
          // still stroking for 0.3 s when the rest begins
          const on = k === 1 && t < 5300;
          return steady.push(t, at({ rightWrist: [0.25 + 0.25 * k, 0.5 + 0.22 * k + (on ? 0.025 * Math.sin((2 * Math.PI * hz * t) / 1000) : 0)] }), 4 / 3)!;
        };
        const r = calibrateStroke(samples(0, 5000, at_), samples(5000, 8000, at_), "");
        assert.ok(r.ok, `${hz} Hz, ${reachMs} ms: ${r.ok ? "" : r.problem}`);
        assert.ok(Math.abs(r.calibration.rateHz - hz) < 0.15 * hz, `${hz} Hz read as ${r.calibration.rateHz}`);
        assert.ok(r.calibration.amplitude < 0.25, `size ${r.calibration.amplitude}`);
      }
    }
  });

  it("a hand that only reaches for the lap and lies there isn't stroking", () => {
    const at_ = (t: number) => at({ rightWrist: [0.25 + 0.25 * Math.min(1, t / 1000), 0.5 + 0.22 * Math.min(1, t / 1000)] });
    assert.equal(calibrateStroke(samples(0, 5000, at_), samples(5000, 8000, at_), "").ok, false);
  });

  const rest = samples(5000, 8000, () => at());

  it("picks the stroking hand, its centre, size and rate", () => {
    const r = calibrateStroke(samples(0, 5000, (t) => stroke(t, 1.5)), rest, "2026-11-12T00:00:00Z");
    assert.ok(r.ok, r.ok ? "" : r.problem);
    const c = r.calibration;
    assert.equal(c.hand, "right");
    assert.ok(Math.abs(c.rateHz - 1.5) < 0.3, `rate ${c.rateHz}`);
    assert.ok(c.amplitude > 0.2 && c.amplitude < 0.32, `amplitude ${c.amplitude}`);
    assert.ok(Math.abs(c.cx) < 0.05 && Math.abs(c.cy - 0.075) < 0.05, `centre ${c.cx}, ${c.cy}`);
    // and the tracker recognizes the same stroke with it
    const tr = createStrokeTracker(c);
    let s = "";
    for (let t = 0; t < 3000; t += STEP) s = tr.push(t, stroke(t, 1.5));
    assert.equal(s, "in");
  });

  it("calibrates an outward stroke seen from the side", () => {
    const f = (t: number) =>
      at({ leftShoulder: [0.41, 0.3], rightShoulder: [0.39, 0.3], leftHip: [0.41, 0.7], rightHip: [0.39, 0.7], leftWrist: [0.42, 0.5], rightWrist: [0.5 + 0.04 * Math.sin((2 * Math.PI * 1.5 * t) / 1000), 0.7] });
    const r = calibrateStroke(samples(0, 5000, f), samples(5000, 8000, () => f(0)), "");
    assert.ok(r.ok, r.ok ? "" : r.problem);
    assert.equal(r.calibration.hand, "right");
    const tr = createStrokeTracker(r.calibration);
    let s = "";
    for (let t = 0; t < 3000; t += STEP) s = tr.push(t, f(t));
    assert.equal(s, "in");
  });

  it("says why it can't calibrate", () => {
    const noHips = (t: number) => pose({ ...SEATED, leftHip: [0.58, 0.7, 0.1], rightHip: [0.42, 0.7, 0.1], rightWrist: [0.5, 0.72 + 0.04 * Math.sin(t / 100)] });
    const cases: [PoseSample[], PoseSample[], RegExp][] = [
      [samples(0, 5000, noHips), rest, /didn't see your hand/],
      [samples(0, 5000, (t) => stroke(t, 1.5, 0.004)), rest, /No clear back-and-forth/],
      [samples(0, 5000, (t) => stroke(t, 0.2)), rest, /too slow/],
      [samples(0, 5000, (t) => stroke(t, 1.5)), samples(5000, 8000, (t) => stroke(t, 1.5)), /moved almost as much while resting/],
      [samples(0, 300, (t) => stroke(t)), rest, /Too few camera frames/],
    ];
    for (const [s, r, re] of cases) {
      const out = calibrateStroke(s, r, "");
      assert.equal(out.ok, false);
      assert.match(out.ok ? "" : out.problem, re);
    }
  });

  it("round-trips through storage text and rejects junk", () => {
    const r = calibrateStroke(samples(0, 5000, (t) => stroke(t, 1.5)), rest, "x");
    assert.ok(r.ok);
    assert.deepEqual(parseStrokeCalibration(JSON.stringify(r.calibration)), r.calibration);
    for (const bad of [undefined, "", "{", '{"v":2}', '{"v":1,"hand":"up","cx":0,"cy":0,"amplitude":1,"rateHz":1}', '{"v":1,"hand":"left","cx":0,"cy":0,"amplitude":0,"rateHz":1}']) {
      assert.equal(parseStrokeCalibration(bad), undefined, String(bad));
    }
  });
});

describe("stroking / hands_off action checks", () => {
  const feed = (c: ReturnType<typeof createActionCheck>, from: number, to: number, f: (t: number) => NormPoint[], facePresent = true) => {
    for (let t = from; t < to; t += STEP) c.push({ t, facePresent, personPresent: true, pose: f(t), aspect: 4 / 3 });
  };

  it("stroking passes after the hold, without needing the face", () => {
    const c = createActionCheck(spec({ check: "action", action: "stroking", holdSec: 2 }));
    feed(c, 0, 1500, (t) => stroke(t), false);
    assert.equal(c.result().passed, false);
    feed(c, 1500, 3500, (t) => stroke(t), false);
    assert.equal(c.result().passed, true);
  });

  it("hands_off passes while not stroking, and fails a long window spent stroking", () => {
    const c = createActionCheck(spec({ check: "action", action: "hands_off", holdSec: 2 }));
    feed(c, 0, 2500, () => at(AWAY));
    assert.equal(c.result().passed, true);
    const long = createActionCheck(spec({ check: "action", action: "hands_off", holdSec: 2, start: 0, end: 30 }));
    feed(long, 0, 30_000, (t) => stroke(t));
    assert.equal(long.result().passed, false);
  });

  it("hands_off needs both hands away from the crotch and the breasts", () => {
    const run = (over: Over) => {
      const c = createActionCheck(spec({ check: "action", action: "hands_off", holdSec: 2 }));
      feed(c, 0, 2500, () => at({ ...AWAY, ...over }));
      return { passed: c.result().passed, hint: c.result().hint };
    };
    assert.deepEqual(run({ rightWrist: [0.5, 0.74] }), { passed: false, hint: ACTION_HINTS.offCrotch });
    // the wrist is away, the fingers reach the crotch
    assert.deepEqual(run({ rightWrist: [0.36, 0.72], rightIndex: [0.44, 0.73], rightPinky: [0.44, 0.75] }), { passed: false, hint: ACTION_HINTS.offCrotch });
    assert.deepEqual(run({ leftWrist: [0.55, 0.42] }), { passed: false, hint: ACTION_HINTS.offBreasts });
    // out of the picture: it could be anywhere
    assert.deepEqual(run({ leftWrist: [0.8, 0.7, 0.05] }), { passed: false, hint: FRAMING_HINTS.hands });
    // on the head, or on the knees
    assert.equal(run({ leftWrist: [0.55, 0.1], rightWrist: [0.45, 0.1] }).passed, true);
    assert.equal(run({ leftWrist: [0.62, 0.95], rightWrist: [0.38, 0.95] }).passed, true);
  });

  it("a hand at the hands_off limit doesn't flicker", () => {
    const c = createActionCheck(spec({ check: "action", action: "hands_off", holdSec: 2 }));
    const edge = 0.5 - (HANDS_OFF.crotch * 0.65 * 0.4) / (4 / 3);
    let changes = 0;
    let was = "";
    feed(c, 0, 1000, () => at(AWAY));
    for (let i = 0; i < 100; i++) {
      feed(c, 1000 + i * STEP, 1001 + i * STEP, () => at({ ...AWAY, rightWrist: [edge + (i % 2 ? 0.005 : -0.005), 0.74] }));
      if (was && c.live().state !== was) changes++;
      was = c.live().state;
    }
    assert.equal(changes, 0);
  });

  it("explains a lap out of view", () => {
    const c = createActionCheck(spec({ check: "action", action: "stroking", holdSec: 2 }));
    feed(c, 0, 1500, () => at({ leftHip: [0.58, 0.7, 0.1], rightHip: [0.42, 0.7, 0.1] }));
    assert.equal(c.result().passed, false);
    assert.equal(c.result().hint, FRAMING_HINTS.hips);
  });
});
