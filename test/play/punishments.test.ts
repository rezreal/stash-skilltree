import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interest, library, scene } from "../core/fixtures.ts";
import { buildGraph, computeProgress, computeVisibility, triggerEdges } from "../../src/core/index.ts";
import type { LibraryInput, MarkerInput, SceneInput } from "../../src/core/types.ts";
import {
  countsAsFail,
  DEFAULT_FAILS,
  drawPunishment,
  foldFails,
  parsePunishTags,
  punishAttempt,
  punishHome,
  punishPool,
  type PunishDrawInput,
  type PunishState,
} from "../../src/play/punishments.ts";
import { DEFAULT_POLICY, type AbortReason } from "../../src/play/types.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const start: PunishState = { since: T0, fails: 0 };
const failed = (id: string, min: number, extra: Partial<SceneInput> = {}) => scene(id, [], { failedAt: at(min), ...extra });
const passed = (id: string, min: number) => scene(id, [], { completedAt: at(min), quality: 0.6 });

describe("what is a fail", () => {
  const no = { loop: false, cameraLost: false };
  it("a rule that ended the attempt, never stopping it or an error", () => {
    const yes: AbortReason[] = ["inattention-timeout", "attention-below-threshold", "prompts-below-threshold", "track-below-threshold", "spend-declined"];
    for (const r of yes) assert.equal(countsAsFail(r, no), true, r);
    for (const r of ["user", "error", "exposure-below-minimum", undefined] as const) assert.equal(countsAsFail(r, no), false);
  });
  it("not in loops, and not when the camera went away", () => {
    assert.equal(countsAsFail("prompts-below-threshold", { ...no, loop: true }), false);
    assert.equal(countsAsFail("inattention-timeout", { ...no, cameraLost: true }), false);
  });
});

describe("foldFails", () => {
  it("counts fails in a row; a passed clip of any quality starts over", () => {
    assert.equal(foldFails(start, [failed("b", 2), failed("a", 1)]).fails, 2);
    const s = foldFails(start, [failed("a", 1), failed("b", 2), passed("c", 3), failed("d", 4)]);
    assert.deepEqual([s.fails, s.since], [1, at(4)]);
  });
  it("the same clip failed and then passed", () => {
    assert.equal(foldFails(start, [failed("a", 1, { completedAt: at(2), quality: 1 })]).fails, 0);
    assert.equal(foldFails(start, [failed("a", 3, { completedAt: at(2), quality: 1 })]).fails, 1);
  });
  it("loops and unscored clips do neither", () => {
    const loop = scene("l", [], { completedAt: at(2) });
    assert.equal(foldFails(start, [failed("a", 1), loop, failed("b", 3)]).fails, 2);
  });
  it("folding again changes nothing", () => {
    const list = [failed("a", 1), failed("b", 2)];
    const once = foldFails(start, list);
    assert.equal(foldFails(once, list), once);
  });
  it("nothing counts before counting began or while a punishment is open", () => {
    const none: PunishState = { fails: 0 };
    assert.equal(foldFails(none, [failed("a", 1)]), none);
    const open: PunishState = { ...start, sceneId: "9" };
    assert.equal(foldFails(open, [failed("a", 1)]), open);
  });
});

describe("tags", () => {
  const tag = (id: string, f: Record<string, unknown>) => ({ id, name: id, custom_fields: { "st.kind": "punishment", ...f } });
  it("reads the limit leniently", () => {
    const after = (v: unknown) => parsePunishTags([tag("1", { "st.punish_after": v })])[0].after;
    assert.deepEqual([undefined, "5", 0, 99, "x"].map(after), [DEFAULT_FAILS, 5, DEFAULT_FAILS, 10, DEFAULT_FAILS]);
  });
  it("another tag can't hide an open punishment", () => {
    const tags = parsePunishTags([tag("1", {}), tag("2", { "st.punish_since": T0 }), tag("3", { "st.punish_since": T0, "st.punish_scene": "7" })]);
    assert.equal(punishHome(tags)?.id, "3");
    assert.equal(punishHome(tags.slice(0, 2))?.id, "2");
  });
});

const spend: MarkerInput = { id: "m", title: "5", seconds: 1, check: "spend" };

function input(lib: LibraryInput, outside: SceneInput[] = []): PunishDrawInput {
  const graph = buildGraph(lib);
  const progress = computeProgress(graph);
  return {
    library: lib,
    outside: { scenes: outside, performers: [] },
    graph,
    progress,
    visibility: computeVisibility(graph, progress),
    edges: triggerEdges(lib),
    now: new Date(at(100)),
    policyTags: [{ id: "loop", name: "loop", rules: ["exposure"] }],
    tags: [{ id: "90", name: "Punishment", after: 3, state: start }],
  };
}

describe("drawing", () => {
  const lib = library({
    interestTags: [interest("t0", "Trance", 0), interest("t1", "Trance", 1)],
    scenes: [
      scene("entry", ["t0"]),
      scene("locked", ["t1", "90"]),
      scene("loop", ["t0", "90", "loop"]),
      scene("coins", ["t0", "90"], { markers: [spend] }),
      scene("empty", ["t0", "90"], { durationSec: 0 }),
    ],
  });
  it("the tag is enough: locked levels and clips outside the tree can be drawn", () => {
    const pool = punishPool(input(lib, [scene("out", ["90"])]));
    assert.deepEqual(pool.clips.map((c) => c.scene.id).sort(), ["locked", "out"]);
    assert.deepEqual([pool.tagged, pool.excluded], [5, 3]);
  });
  it("never drawn goes first; a clip that doesn't play is left out", () => {
    const i = input(lib, [scene("out", ["90"], { punishedAt: at(5) })]);
    assert.equal(drawPunishment(i, undefined, () => 0.99)?.id, "locked");
    assert.equal(drawPunishment(i, "locked", () => 0.99)?.id, "out");
  });
  it("a single clip comes again; none at all gives none", () => {
    assert.equal(drawPunishment(input(library({ scenes: [scene("a", ["90"], { punishedAt: at(5) })] })))?.id, "a");
    assert.equal(drawPunishment(input(library({ scenes: [scene("a", [])] }))), undefined);
  });
});

describe("a try at the punishment", () => {
  const nod: MarkerInput = { id: "n", title: "nod", seconds: 1, check: "action", action: "nod" };
  const clip = scene("a", ["90"], { markers: [nod] });
  const policy = { ...DEFAULT_POLICY, rules: ["attention", "prompts", "track"] as (typeof DEFAULT_POLICY)["rules"] };
  it("has the clip's own rules and prompts", () => {
    assert.deepEqual(punishAttempt(clip, policy), { scene: clip, policy });
  });
  it("can't turn into a loop or ask for coins after the draw", () => {
    const loop = { ...DEFAULT_POLICY, rules: ["exposure", "prompts"] as (typeof DEFAULT_POLICY)["rules"], allowUserPause: true };
    const t = punishAttempt({ ...clip, markers: [nod, spend] }, loop);
    assert.deepEqual([t.policy.rules, t.policy.allowUserPause, t.scene.markers.length], [["attention", "prompts"], false, 1]);
  });
});
