import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createXRFrameBuilder } from "../../src/prompts/xrBody.ts";
import { createXRStrokeRecorder } from "../../src/prompts/xrStrokeRecorder.ts";
import { hand, LAP_R, snap } from "./xrFixtures.ts";
import type { XRBodySnapshot } from "../../src/prompts/xrBody.ts";

function play(rec: ReturnType<typeof createXRStrokeRecorder>, from: number, to: number, at: (t: number) => XRBodySnapshot, b = createXRFrameBuilder()) {
  const phases: string[] = [];
  for (let t = from; t < to; t += 33) {
    const p = rec.push(b.push(at(t)));
    if (phases[phases.length - 1] !== p) phases.push(p);
  }
  return phases;
}

const stroking = (t: number) => snap(t, { right: hand({ ...LAP_R, y: LAP_R.y + 0.06 * Math.sin((2 * Math.PI * 1.5 * t) / 1000) }) });

describe("createXRStrokeRecorder", () => {
  it("waits for hands, counts down, records stroke and rest, calibrates the stroking hand", () => {
    const rec = createXRStrokeRecorder(() => "2026-12-11T00:00:00Z");
    const b = createXRFrameBuilder();
    assert.deepEqual(play(rec, 0, 1000, (t) => snap(t, { left: undefined, right: undefined }), b), ["waiting"]);
    // countdown 1000..4000, stroke 4000..9000, rest 9000..12000
    const phases = play(rec, 1000, 13000, (t) => (t < 9000 ? stroking(t) : snap(t)), b);
    assert.deepEqual(phases, ["countdown", "stroke", "rest", "done"]);
    const r = rec.result;
    assert.ok(r?.ok, r && !r.ok ? r.problem : "");
    assert.equal(r.calibration.hand, "right");
    assert.ok(Math.abs(r.calibration.rateHz - 1.5) < 0.3, String(r.calibration.rateHz));
    assert.equal(r.calibration.savedAt, "2026-12-11T00:00:00Z");
  });
  it("reports a still hand as a problem", () => {
    const rec = createXRStrokeRecorder(() => "");
    play(rec, 0, 13000, (t) => snap(t));
    assert.equal(rec.phase, "done");
    assert.equal(rec.result?.ok, false);
  });
  it("goes back to waiting when the hands leave during the countdown", () => {
    const rec = createXRStrokeRecorder(() => "");
    const phases = play(rec, 0, 2000, (t) => (t < 1000 ? snap(t) : snap(t, { left: undefined, right: undefined })));
    assert.deepEqual(phases, ["countdown", "waiting"]);
  });
});
