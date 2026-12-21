// Prompts judged from Toy Sync's pressure sensor: edge (then hands off),
// no_orgasm, orgasm; their scheduling, release and Toy Sync's events.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createToyCheck, TOY_HINTS, TOY_THRESHOLDS as T } from "../../src/prompts/toyCheck.ts";
import type { ToyCheck } from "../../src/prompts/toyCheck.ts";
import { createPromptRunner } from "../../src/prompts/runner.ts";
import { DEFAULT_ACTION_WINDOWS, promptSpecs } from "../../src/prompts/specs.ts";
import { releaseFor, scheduleChecks, uncheckableReason, usesWebcam } from "../../src/checks/schedule.ts";
import {
  createToySyncWatch,
  EDGE_EVENT,
  EDGING_EVENT,
  ORGASM_EVENT,
  SENSOR_EVENT,
  sendRelease,
  STATUS_EVENT,
  statusHasSensor,
  toyEventFrom,
} from "../../src/integrations/toysync.ts";
import { actionWords } from "../../src/checks/wording.ts";
import type { MarkerInput } from "../../src/core/types.ts";
import type { NormPoint, PromptSpec, ToyAction, ViewerFrame } from "../../src/prompts/types.ts";
import { pose, spec } from "./fixtures.ts";

// seated in front of a 4:3 webcam (as in stroke.test.ts)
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
const stroking = (t: number): NormPoint[] => at({ rightWrist: [0.5, 0.72 + 0.04 * Math.sin((2 * Math.PI * 2 * t) / 1000)] });
const STEP = 66;

function toy(action: ToyAction, over: Partial<PromptSpec> = {}): ToyCheck {
  return createToyCheck(spec({ check: "action", action, start: 0, end: 60, holdSec: 2, ...over }), action);
}
function frames(c: ToyCheck, from: number, to: number, p: (t: number) => NormPoint[] | undefined): void {
  for (let t = from; t < to; t += STEP) {
    const f: ViewerFrame = { t, facePresent: true, personPresent: true, aspect: 4 / 3 };
    const q = p(t);
    if (q) f.pose = q;
    c.push(f);
  }
}
function readings(c: ToyCheck, from: number, to: number): void {
  for (let t = from; t < to; t += 100) c.pushToy({ type: "sensor", t });
}

describe("edge", () => {
  it("passes when the edge comes and the hands come off", () => {
    const c = toy("edge");
    readings(c, 0, 20_000);
    frames(c, 0, 10_000, stroking);
    c.pushToy({ type: "density", t: 5000, density: 12, threshold: 20 });
    assert.equal(c.result().passed, false);
    assert.match(c.result().detail, /60% of the edge/);
    c.pushToy({ type: "edge", t: 10_000 });
    // the viewer lets go a moment later
    frames(c, 10_000, 11_000, stroking);
    frames(c, 11_000, 20_000, () => at());
    const r = c.result();
    assert.equal(r.passed, true, r.detail);
    assert.equal(r.progress, 1);
    assert.equal(r.detail, "edge reached, hands off");
  });

  it("the density reaching the threshold is an edge too (outside Toy Sync's edging scenes)", () => {
    const c = toy("edge");
    c.pushToy({ type: "density", t: 1000, density: 20, threshold: 20 });
    assert.equal(c.result().passed, true);
    assert.equal(c.result().detail, "edge reached");
  });

  it("fails when stroking goes on after the edge", () => {
    const c = toy("edge");
    frames(c, 0, 5000, stroking);
    c.pushToy({ type: "edge", t: 5000 });
    frames(c, 5000, 12_000, stroking);
    const r = c.result();
    assert.equal(r.passed, false);
    assert.equal(r.detail, "kept stroking after the edge");
    assert.equal(r.hint, TOY_HINTS.handsOff);
  });

  it("stroking within the grace after the edge is forgiven", () => {
    const c = toy("edge");
    frames(c, 0, 5000, stroking);
    c.pushToy({ type: "edge", t: 5000 });
    frames(c, 5000, 5000 + T.edgeGraceMs, stroking);
    frames(c, 5000 + T.edgeGraceMs, 15_000, () => at());
    assert.equal(c.result().passed, true);
  });

  it("an orgasm fails it", () => {
    const c = toy("edge");
    c.pushToy({ type: "edge", t: 1000 });
    c.pushToy({ type: "orgasm", t: 2000, allowed: false });
    assert.deepEqual(c.result(), { passed: false, progress: 0, detail: "came" });
  });

  it("no edge, no pass; no reading says so", () => {
    const c = toy("edge");
    assert.equal(c.result().passed, false);
    assert.equal(c.result().hint, TOY_HINTS.noSensor);
    c.reset();
    c.pushToy({ type: "edge", t: 1 });
    c.reset();
    assert.equal(c.result().passed, false);
  });
});

describe("no_orgasm and orgasm", () => {
  it("no_orgasm passes with the sensor reading most of the window", () => {
    const c = toy("no_orgasm", { end: 10 });
    readings(c, 0, 5000);
    assert.equal(c.result().passed, false, "5 of 10 s");
    readings(c, 5000, 7000);
    assert.equal(c.result().passed, true);
    c.pushToy({ type: "orgasm", t: 7000, allowed: false });
    assert.equal(c.result().passed, false);
    assert.equal(c.result().detail, "came");
  });

  it("a gap in the readings doesn't count as evidence", () => {
    const c = toy("no_orgasm", { end: 10 });
    c.pushToy({ type: "sensor", t: 0 });
    c.pushToy({ type: "sensor", t: 9000 });
    assert.equal(c.result().passed, false);
  });

  it("orgasm passes once one is detected", () => {
    const c = toy("orgasm");
    assert.equal(c.result().passed, false);
    c.pushToy({ type: "orgasm", t: 1000, allowed: true });
    assert.deepEqual(c.result(), { passed: true, progress: 1, detail: "came" });
  });
});

describe("specs, schedule and the runner", () => {
  const m = (action: string, seconds = 10): MarkerInput => ({ id: action, seconds, title: action, check: "action", action }) as MarkerInput;

  it("long default windows; an explicit end wins", () => {
    const specs = promptSpecs([m("edge"), m("orgasm", 100), { ...m("no_orgasm", 200), endSeconds: 230 }, m("nod", 300)]);
    const by = new Map(specs.map((s) => [s.action, s.end - s.start]));
    assert.equal(by.get("edge"), DEFAULT_ACTION_WINDOWS.edge);
    assert.equal(by.get("orgasm"), 30);
    assert.equal(by.get("no_orgasm"), 30);
    assert.equal(by.get("nod"), 5);
  });

  it("needs the sensor, not the camera; edge uses the webcam, the others don't", () => {
    const e = spec({ check: "action", action: "edge" });
    const o = spec({ check: "action", action: "orgasm" });
    const none = { speech: false, vision: false, camera: false, tracker: false };
    assert.equal(uncheckableReason(e, none), "no Toy Sync sensor");
    assert.equal(uncheckableReason(e, { ...none, toy: true }), undefined);
    assert.equal(uncheckableReason(o, { ...none, toy: true, xrHands: true }), undefined);
    assert.equal(usesWebcam(e), true);
    assert.equal(usesWebcam(o), false);
  });

  it("release: orgasm allows, edge and no_orgasm deny, nothing withdraws", () => {
    const a = (action: string) => ({ check: "action" as const, action: action as ToyAction });
    assert.equal(releaseFor([]), undefined);
    assert.equal(releaseFor([{ check: "action", action: "nod" }]), undefined);
    assert.equal(releaseFor([a("edge")]), false);
    assert.equal(releaseFor([a("no_orgasm"), a("orgasm")]), true);
    const sched = scheduleChecks([{ spec: spec({ check: "action", action: "orgasm", start: 0, end: 30 }), phase: "active" }], 5);
    assert.equal(sched.release, true);
    assert.equal(sched.actionRate, false, "no webcam for orgasm");
  });

  it("the runner feeds Toy Sync's events to the active sensor prompts", () => {
    const s = spec({ markerId: "e", check: "action", action: "edge", start: 0, end: 30 });
    const runner = createPromptRunner([s]);
    runner.update({ videoTime: 1, nowMs: 0 });
    runner.feedToy({ type: "edge", t: 100 });
    const ev = runner.update({ videoTime: 31, nowMs: 30_000 });
    assert.deepEqual(ev.results, [{ markerId: "e", passed: true }]);
  });

  it("actions have words", () => {
    assert.equal(actionWords("edge"), "Edge, then hands off");
    assert.equal(actionWords("orgasm"), "Cum now");
  });
});

describe("Toy Sync's events", () => {
  it("maps sensor, status, edge and orgasm events", () => {
    assert.deepEqual(toyEventFrom(SENSOR_EVENT, { kind: "civet", pressure: 7.9, at: 12 }, 99), { type: "sensor", t: 12 });
    assert.equal(toyEventFrom(SENSOR_EVENT, { pressure: null }, 99), undefined);
    assert.deepEqual(toyEventFrom(STATUS_EVENT, { edging: { density: 18, threshold: 20 } }, 99), { type: "density", t: 99, density: 18, threshold: 20 });
    assert.equal(toyEventFrom(STATUS_EVENT, { devices: [] }, 99), undefined);
    assert.deepEqual(toyEventFrom(EDGE_EVENT, { at: 5, density: 21, threshold: 20, edges: 1 }, 99), { type: "edge", t: 5 });
    assert.deepEqual(toyEventFrom(ORGASM_EVENT, { at: 6, allowed: true, rhythmic: false }, 99), { type: "orgasm", t: 6, allowed: true });
    assert.equal(toyEventFrom("toysync:gain", { gain: 1 }, 99), undefined);
  });

  it("a status has a sensor while a connected input device reads", () => {
    const dev = (connection: string, pressure: number | null) => ({ devices: [{ kind: "civet", status: { connection, sensor: { pressure } } }] });
    assert.equal(statusHasSensor(dev("connected", 3.2)), true);
    assert.equal(statusHasSensor(dev("connected", null)), false);
    assert.equal(statusHasSensor(dev("disconnected", 3.2)), false);
    assert.equal(statusHasSensor(undefined), false);
  });

  it("the watch listens, knows when the sensor is live, and stops listening", () => {
    const target = new EventTarget();
    let now = 1000;
    const watch = createToySyncWatch({ target, api: { status: () => ({ devices: [] }) }, now: () => now });
    const seen: string[] = [];
    watch.subscribe((e) => seen.push(e.type));
    assert.equal(watch.live(now), false);
    target.dispatchEvent(new CustomEvent(SENSOR_EVENT, { detail: { pressure: 4, at: now } }));
    target.dispatchEvent(new CustomEvent(EDGE_EVENT, { detail: { at: now } }));
    assert.equal(watch.live(now), true);
    now += 5000;
    assert.equal(watch.live(now), false, "readings stopped");
    watch.dispose();
    target.dispatchEvent(new CustomEvent(ORGASM_EVENT, { detail: { at: now, allowed: true } }));
    assert.deepEqual(seen, ["sensor", "edge"]);
  });

  it("the API's status counts before the first reading", () => {
    const status = { devices: [{ kind: "civet", status: { connection: "connected", sensor: { pressure: 1 } } }] };
    const watch = createToySyncWatch({ target: new EventTarget(), api: { status: () => status } });
    assert.equal(watch.live(0), true);
    watch.dispose();
  });

  it("allows and denies release with our source", () => {
    const seen: unknown[] = [];
    const target = { dispatchEvent: (e: Event) => (seen.push([e.type, (e as CustomEvent).detail]), true) };
    sendRelease(true, target);
    sendRelease(null, target);
    assert.deepEqual(seen, [
      [EDGING_EVENT, { source: "skilltree", allow: true }],
      [EDGING_EVENT, { source: "skilltree", allow: null }],
    ]);
  });
});
