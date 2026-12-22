import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHandsSteadier, createPointSteadier, STEADY } from "../../src/perception/steady.ts";
import { createDarkMonitor, LIGHT, meanBrightness } from "../../src/perception/light.ts";

/** seeded, roughly normal noise */
function noise(): () => number {
  let s = 7;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  return () => rnd() + rnd() + rnd() + rnd() - 2;
}

const run = (fps: number, seconds: number, y: (t: number) => number): number[] => {
  const f = createPointSteadier();
  return Array.from({ length: fps * seconds }, (_, i) => f.push((i * 1000) / fps, [{ x: 0.5, y: y(i / fps) }])![0]!.y);
};
const travel = (v: number[]) => v.slice(1).reduce((a, x, i) => a + Math.abs(x - v[i]!), 0);
const size = (v: number[]) => Math.max(...v) - Math.min(...v);

describe("createPointSteadier", () => {
  for (const fps of [15, 8]) {
    it(`calms a still person at ${fps} per second`, () => {
      const n = noise();
      const raw = Array.from({ length: fps * 40 }, () => 0.5 + 0.01 * n());
      const out = run(fps, 40, (t) => raw[Math.round(t * fps)]!);
      assert.ok(travel(out) < 0.3 * travel(raw), `${travel(out) / travel(raw)}`);
    });

    it(`large quick strokes aren't taken for misplaced points at ${fps} per second`, () => {
      const out = run(fps, 10, (t) => 0.5 + 0.04 * Math.sin(2 * Math.PI * 2 * t)).slice(fps * 2);
      let turns = 0;
      for (let i = 2; i < out.length; i++) if ((out[i]! - out[i - 1]!) * (out[i - 1]! - out[i - 2]!) < 0) turns++;
      assert.ok(Math.abs(turns - 32) <= 2, `${turns} turns in 8 s, expected 32`);
    });

    it(`keeps the size of strokes at ${fps} per second`, () => {
      for (const [hz, amp, keep] of [[1, 0.08, 0.95], [2, 0.08, 0.85], [2, 0.03, 0.7]] as const) {
        const out = run(fps, 20, (t) => 0.5 + amp * Math.sin(2 * Math.PI * hz * t + 0.4)).slice(fps * 3);
        assert.ok(size(out) > keep * 2 * amp * 0.95, `${hz} Hz ${amp}: ${size(out) / (2 * amp)}`);
      }
    });
  }

  it("ignores a one-frame jump at rest but follows a real move", () => {
    const f = createPointSteadier();
    const at = (i: number, y: number) => f.push(i * 66, [{ x: 0.5, y }])![0]!.y;
    for (let i = 0; i < 10; i++) at(i, 0.5);
    assert.equal(at(10, 0.8), 0.5);
    assert.equal(at(11, 0.5), 0.5);
    at(12, 0.8);
    at(13, 0.8);
    assert.ok(at(14, 0.8) > 0.77);
  });

  it("starts afresh after a gap; nobody stays nobody", () => {
    const f = createPointSteadier();
    f.push(0, [{ x: 0.1, y: 0.1 }]);
    assert.equal(f.push(66, undefined), undefined);
    assert.deepEqual(f.push(100 + STEADY.maxGapMs, [{ x: 0.9, y: 0.9, visibility: 0.4 }]), [{ x: 0.9, y: 0.9, visibility: 0.4 }]);
  });
});

describe("createHandsSteadier", () => {
  it("keeps each hand's filter when the model swaps their order", () => {
    const f = createHandsSteadier();
    const l = [{ x: 0.2, y: 0.5 }];
    const r = [{ x: 0.8, y: 0.5 }];
    f.push(0, [l, r]);
    assert.deepEqual(f.push(66, [r, l]), [r, l]);
    assert.deepEqual(f.push(132, [l]), [l]);
    assert.deepEqual(f.push(198, []), []);
  });
});

describe("light", () => {
  it("mean brightness", () => {
    assert.equal(meanBrightness([]), undefined);
    assert.ok(Math.abs(meanBrightness([255, 255, 255, 255, 0, 0, 0, 255])! - 0.5) < 1e-9);
  });

  it("dark only once it lasted, and bright again only well above the limit", () => {
    const m = createDarkMonitor();
    assert.equal(m(0, 0.05), false);
    assert.equal(m(LIGHT.settleMs, 0.05), true);
    assert.equal(m(9000, 0.23), true);
    assert.equal(m(10000, 0.5), true);
    assert.equal(m(10000 + LIGHT.settleMs, 0.5), false);
  });
});
