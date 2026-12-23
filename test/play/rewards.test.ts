import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interest, library, performer, scene } from "../core/fixtures.ts";
import { buildGraph, computeProgress, computeVisibility, triggerEdges } from "../../src/core/index.ts";
import type { LibraryInput, SceneInput } from "../../src/core/types.ts";
import {
  drawClip,
  foldRewards,
  isVeryGood,
  nextInTurn,
  parseRewardState,
  parseRewardTags,
  performerWeights,
  rewardHome,
  rewardMayPlay,
  rewardPool,
  rewardStatus,
  rewardUntil,
  storedQuality,
  vouchers,
  type DrawInput,
  type RewardState,
} from "../../src/play/rewards.ts";
import { createSession, step } from "../../src/play/session.ts";
import { DEFAULT_POLICY, type WatchPolicy } from "../../src/play/types.ts";

const T0 = "2026-01-01T00:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const start: RewardState = { since: T0, run: 0, earned: 0, drawn: 0 };
const played = (id: string, min: number, quality: number | undefined = 1, missedPrompts = 0): SceneInput =>
  scene(id, [], { completedAt: at(min), completions: 1, missedPrompts, ...(quality === undefined ? {} : { quality }) });

describe("earning", () => {
  it("three very good clips in a row earn one voucher, and the run starts again", () => {
    const { state, steps } = foldRewards(start, [played("c", 3), played("a", 1, 0.9), played("b", 2)]);
    assert.deepEqual(steps.map((s) => [s.sceneId, s.before, s.run, s.voucher]), [
      ["a", 0, 1, false],
      ["b", 1, 2, false],
      ["c", 2, 0, true],
    ]);
    assert.deepEqual(state, { since: at(3), run: 0, earned: 1, drawn: 0 });
    assert.equal(vouchers(state), 1);
  });

  it("a weaker clip or a missed prompt resets the run", () => {
    assert.equal(isVeryGood(0.9, 0), true);
    assert.equal(isVeryGood(0.899, 0), false);
    assert.equal(isVeryGood(1, 1), false);
    assert.equal(foldRewards(start, [played("a", 1), played("b", 2), played("c", 3, 0.89), played("d", 4)]).state.run, 1);
    assert.equal(foldRewards(start, [played("a", 1), played("b", 2), played("c", 3, 1, 1)]).state.run, 0);
  });

  it("unscored clips and clips from before this version neither count nor reset", () => {
    const { state } = foldRewards(start, [played("a", 1), { ...played("x", 2), quality: undefined }, played("b", 3)]);
    assert.equal(state.run, 2);
  });

  it("completions up to the checkpoint don't count, nor does anything without one", () => {
    assert.equal(foldRewards(start, [played("a", -5), played("b", 0)]).steps.length, 0);
    const none = { run: 0, earned: 0, drawn: 0 };
    assert.equal(foldRewards(none, [played("a", 1)]).state, none);
  });

  it("folding the same clips twice grants nothing twice", () => {
    const scenes = [played("a", 1), played("b", 2), played("c", 3)];
    const once = foldRewards(start, scenes).state;
    const twice = foldRewards(once, scenes);
    assert.equal(twice.state, once);
    assert.equal(twice.steps.length, 0);
    // the same scene listed twice is one completion
    assert.equal(foldRewards(start, [scenes[0], scenes[0], scenes[1]]).state.run, 2);
  });

  it("a repeat counts by itself and keeps what its earlier completion gave", () => {
    const a1 = foldRewards(start, [played("a", 1)]).state;
    const b = foldRewards(a1, [played("a", 1), played("b", 2)]).state;
    // a's fields are overwritten by the repeat
    const again = foldRewards(b, [played("a", 3), played("b", 2)]).state;
    assert.deepEqual([again.run, again.earned], [0, 1]);
    const weak = foldRewards(b, [played("a", 3, 0.5), played("b", 2)]).state;
    assert.deepEqual([weak.run, weak.earned], [0, 0]);
  });

  it("a checkpoint that was never written is made up for", () => {
    const a = foldRewards(start, [played("a", 1)]).state;
    // b's and c's tag writes failed
    assert.equal(foldRewards(a, [played("a", 1), played("b", 2), played("c", 3)]).state.earned, 1);
  });
});

describe("storedQuality", () => {
  const session = (policy: WatchPolicy) => {
    let s = createSession({ scene: scene("7", [], { durationSec: 4 }), policy, nowMs: 0 });
    s = step(s, { type: "play" });
    for (let i = 0; i <= 16; i++) s = step(s, { type: "tick", nowMs: i * 250, videoTime: i / 4, attending: true, playing: true });
    return step(s, { type: "ended", nowMs: 4000 });
  };
  it("rounds down, so nothing is lifted over the limit", () => {
    assert.equal(storedQuality(session(DEFAULT_POLICY), DEFAULT_POLICY, 0.89999), 0.899);
    assert.equal(storedQuality(session(DEFAULT_POLICY), DEFAULT_POLICY, 0.9), 0.9);
  });
  it("exposure loops are unscored", () => {
    const loop: WatchPolicy = { ...DEFAULT_POLICY, rules: ["exposure"] };
    assert.equal(storedQuality(session(loop), loop, 1), "unscored");
  });
});

describe("tags and state", () => {
  it("reads the reward tag; the pool tag is found by st.kind, not by name", () => {
    const tags = parseRewardTags([
      { id: "59", name: "Any name", custom_fields: { "st.kind": "reward", "st.reward_exclude": "102, 7,102", "st.reward_run": 2 } },
      { id: "3", name: "Reward", custom_fields: {} },
    ]);
    assert.deepEqual(tags, [{ id: "59", name: "Any name", excludeTagIds: ["102", "7"], state: { run: 2, earned: 0, drawn: 0 } }]);
  });
  it("bad values read as nothing", () => {
    assert.deepEqual(
      parseRewardState({ "st.reward_since": "soon", "st.reward_run": 9, "st.reward_earned": -1, "st.reward_drawn": "x" }),
      { run: 2, earned: 0, drawn: 0 },
    );
  });
  it("the state's home is the tag that has started, then the lowest id", () => {
    const t = (id: string, since?: string) => ({ id, name: id, excludeTagIds: [], state: { run: 0, earned: 0, drawn: 0, ...(since ? { since } : {}) } });
    assert.equal(rewardHome([]), undefined);
    assert.equal(rewardHome([t("10"), t("9")])?.id, "9");
    assert.equal(rewardHome([t("10", T0), t("9")])?.id, "10");
  });
});

describe("the reward's day", () => {
  const drawn: RewardState = { ...start, earned: 1, drawn: 1, sceneId: "a", drawnAt: "2026-01-01T12:00:00.000Z" };
  it("a drawn clip doesn't expire until it is played", () => {
    assert.deepEqual(rewardStatus(drawn, new Date(2027, 5, 1)), { status: "waiting", sceneId: "a" });
  });
  it("is open until the next day boundary, then locked", () => {
    const s = { ...drawn, startedAt: new Date(2026, 0, 5, 22, 0).toISOString() };
    const until = new Date(2026, 0, 6, 4, 0);
    assert.deepEqual(rewardStatus(s, new Date(2026, 0, 6, 3, 59), 4), { status: "open", sceneId: "a", until });
    assert.deepEqual(rewardStatus(s, until, 4), { status: "none" });
    assert.deepEqual(rewardStatus(s, new Date(2026, 0, 5, 23, 59), 0).status, "open");
    assert.deepEqual(rewardStatus(s, new Date(2026, 0, 6, 0, 0), 0).status, "none");
  });
  it("started after midnight it closes at the same morning's boundary", () => {
    assert.deepEqual(rewardUntil(new Date(2026, 0, 6, 1, 0), 4), new Date(2026, 0, 6, 4, 0));
    assert.deepEqual(rewardUntil(new Date(2026, 0, 6, 4, 0), 4), new Date(2026, 0, 7, 4, 0));
  });
  it("a viewing that runs across the boundary may finish, but not start again", () => {
    const until = new Date(2026, 0, 6, 4, 0);
    const later = new Date(2026, 0, 6, 4, 20);
    assert.equal(rewardMayPlay(until, new Date(2026, 0, 6, 3, 0), true), true);
    assert.equal(rewardMayPlay(until, later, false), true);
    assert.equal(rewardMayPlay(until, later, true), false);
  });
});

const NOW = new Date("2026-06-15T12:00:00.000Z");
const done = { completedAt: "2024-02-01T00:00:00Z", completions: 1 };

function lib(scenes: SceneInput[], extra: Partial<LibraryInput> = {}): LibraryInput {
  return library({
    performers: [performer("P"), performer("Q"), performer("R")],
    interestTags: [interest("t0", "relax", 0), interest("t1", "relax", 1), interest("t2", "relax", 2)],
    scenes,
    ...extra,
  });
}
function input(l: LibraryInput, extra: Partial<DrawInput> = {}): DrawInput {
  const graph = buildGraph(l);
  const progress = computeProgress(graph);
  return {
    graph,
    progress,
    visibility: computeVisibility(graph, progress),
    library: l,
    edges: triggerEdges(l),
    policyTags: [],
    tags: [{ id: "rw", name: "Reward", excludeTagIds: ["no"], state: start }],
    state: { ...start, earned: 1 },
    now: NOW,
    ...extra,
  };
}
const clip = (id: string, tags: string[] = ["t0", "rw"], over: Partial<SceneInput> = {}) =>
  scene(id, tags, { title: `Clip ${id}`, performerIds: ["P"], ...done, ...over });
const ids = (i: DrawInput) => rewardPool(i).clips.map((c) => c.scene.id).sort();

describe("the pool", () => {
  it("takes reward clips only, without the excluded tags and loops", () => {
    const l = lib([clip("a"), clip("b", ["t0"]), clip("c", ["t0", "rw", "no"]), clip("d", ["t0", "rw", "lp"])]);
    const pool = rewardPool(input(l, { policyTags: [{ id: "lp", name: "loop", rules: ["exposure"] } as DrawInput["policyTags"][number]] }));
    assert.deepEqual(pool.clips.map((c) => c.scene.id), ["a"]);
    assert.deepEqual([pool.tagged, pool.excluded], [3, 2]);
  });

  it("never relaxes levels: a locked clip stays out even when nothing else is left", () => {
    const l = lib([clip("x", ["t0"], { completedAt: undefined, completions: 0 }), clip("y", ["t1"]), clip("a", ["t2", "rw"], { completedAt: undefined, completions: 0 })]);
    const i = input(l);
    const pool = rewardPool(i);
    assert.deepEqual([pool.clips.length, pool.tagged, pool.excluded], [0, 1, 0]);
    assert.equal(drawClip(i, () => 0), undefined);
  });

  it("nothing tagged: empty", () => {
    assert.deepEqual(rewardPool(input(lib([clip("b", ["t0"])]))), { clips: [], tagged: 0, excluded: 0 });
  });

  it("same title and performers count as one; an excluded tag on one leaves out all", () => {
    const twin = { title: "Same  Clip" };
    assert.deepEqual(ids(input(lib([clip("a", undefined, twin), clip("b", undefined, { title: "same clip" })]))), ["a"]);
    assert.equal(ids(input(lib([clip("a", undefined, twin), clip("b", undefined, { title: "same clip", performerIds: ["Q"] })]))).length, 2);
    assert.deepEqual(ids(input(lib([clip("a", undefined, twin), clip("b", ["t0", "no"], twin)]))), []);
    // a draw of either copy counts for both
    const [c] = rewardPool(input(lib([clip("a", undefined, twin), clip("b", undefined, { ...twin, rewardedAt: "2026-02-01T00:00:00Z" })]))).clips;
    assert.equal(c.last, Date.parse("2026-02-01T00:00:00Z"));
  });
});

describe("clips without a title", () => {
  it("are never duplicates of each other, nor of a titled one", () => {
    const bare = { title: "" };
    const l = lib([clip("a", undefined, bare), clip("b", undefined, bare), clip("c", undefined, { title: "  " }), clip("d")]);
    assert.deepEqual(ids(input(l)), ["a", "b", "c", "d"]);
    const none = { title: "", performerIds: [] };
    assert.deepEqual(ids(input(lib([]), { outside: { scenes: [clip("x", ["rw"], none), clip("y", ["rw"], none)], performers: [] } })), ["x", "y"]);
  });
  it("an excluded tag or an earlier draw of one doesn't touch the others", () => {
    const l = lib([
      clip("a", ["t0", "rw", "no"], { title: "" }),
      clip("b", undefined, { title: "", rewardedAt: "2026-02-01T00:00:00Z" }),
      clip("c", undefined, { title: "" }),
    ]);
    const pool = rewardPool(input(l));
    assert.deepEqual(pool.clips.map((c) => [c.scene.id, c.last !== undefined]), [["b", true], ["c", false]]);
  });
});

describe("reward scenes outside the tree", () => {
  const unseen = { completedAt: undefined, completions: 0 };
  const out = (...scenes: SceneInput[]) => ({ outside: { scenes, performers: [] } });
  const x = clip("x", ["rw"], { ...unseen, performerIds: [] });

  it("have no level to reach and no performer to wait for: drawable", () => {
    const i = input(lib([]), out(x));
    assert.deepEqual(ids(i), ["x"]);
    assert.equal(drawClip(i, () => 0.99)?.id, "x");
    assert.equal(performerWeights(i.library, NOW)(x), 1);
  });
  it("weigh as other clips next to ones with a performer", () => {
    const i = input(lib([clip("a", undefined, { performerIds: ["Q"] })], { performers: [{ ...performer("Q"), favorite: true }] }), out(x)); // 4 : 1
    assert.equal(drawClip(i, () => 0.79)?.id, "a");
    assert.equal(drawClip(i, () => 0.81)?.id, "x");
  });
  it("a favorite only they have counts", () => {
    const fav = clip("f", ["rw"], { ...unseen, performerIds: ["Z"] });
    const i = input(lib([]), { outside: { scenes: [x, fav], performers: [{ ...performer("Z"), favorite: true }] } }); // 1 : 4
    assert.equal(drawClip(i, () => 0.19)?.id, "x");
    assert.equal(drawClip(i, () => 0.21)?.id, "f");
  });
  it("excluded tags and loops stay out, and untagged scenes too", () => {
    const i = input(lib([]), {
      ...out(clip("n", ["rw", "no"]), clip("l", ["rw", "lp"]), clip("u", [])),
      policyTags: [{ id: "lp", name: "loop", rules: ["exposure"] } as DrawInput["policyTags"][number]],
    });
    const pool = rewardPool(i);
    assert.deepEqual([pool.clips.length, pool.tagged, pool.excluded], [0, 2, 2]);
  });
  it("are no way around a level: a copy in a locked level keeps them out", () => {
    const copy = { title: "Twin", ...unseen };
    const l = lib([clip("y", ["t0"], unseen), clip("z", ["t1"], unseen), clip("a", ["t2"], copy)]);
    assert.deepEqual(ids(input(l, out(clip("x", ["rw"], copy)))), []);
    assert.deepEqual(ids(input(lib([clip("a", ["t0"], copy)]), out(clip("x", ["rw"], copy)))), ["x"]);
  });
  it("a broken tag means an unknown level, not none", () => {
    const l = lib([], { malformed: [{ tagId: "bad", tagName: "Relax ?", problem: "st.level" }] });
    assert.deepEqual(ids(input(l, out(clip("x", ["rw", "bad"], unseen)))), []);
  });
  it("don't open anything in the tree", () => {
    const i = input(lib([clip("a")]), out(x));
    assert.equal(i.library.scenes.length, 1);
    assert.equal(i.graph.scenes.has("x"), false);
  });
});

describe("order", () => {
  it("never drawn goes before drawn, recently played moves back, long ago played doesn't", () => {
    const l = lib([
      clip("drawn", undefined, { rewardedAt: "2025-01-01T00:00:00Z" }),
      clip("recent", undefined, { completedAt: "2026-06-10T00:00:00Z" }),
      clip("stash", undefined, { lastPlayedAt: "2026-06-12T00:00:00Z" }),
      clip("old", undefined, { lastPlayedAt: "2026-01-12T00:00:00Z" }),
    ]);
    assert.deepEqual(nextInTurn(rewardPool(input(l)).clips).map((c) => c.scene.id), ["old"]);
  });
  it("then the ones that waited longest, at least three", () => {
    const clips = [5, 1, 4, 2, 3].map((n) => ({ scene: scene(String(n), []), last: n }));
    assert.deepEqual(nextInTurn(clips).map((c) => c.last), [1, 2, 3]);
  });
  it("the tag's own date stands in when the scene's write failed", () => {
    const l = lib([clip("a"), clip("b")]);
    const i = input(l, { state: { ...start, earned: 2, drawn: 1, sceneId: "a", drawnAt: "2026-06-01T00:00:00Z" } });
    assert.deepEqual(nextInTurn(rewardPool(i).clips).map((c) => c.scene.id), ["b"]);
  });
});

describe("performer weighting", () => {
  it("series, then favorite, then played, then the rest", () => {
    const l = lib(
      [
        clip("p", undefined, { completedAt: "2026-06-14T12:00:00.000Z" }),
        clip("p2", undefined, { completedAt: undefined, completions: 0 }),
        clip("q", undefined, { performerIds: ["Q"] }),
        clip("r", undefined, { performerIds: ["R"], completedAt: undefined, completions: 0 }),
        clip("s", undefined, { performerIds: ["S"], completedAt: undefined, completions: 0 }),
      ],
      {
        performers: [performer("P"), { ...performer("Q"), favorite: true }, performer("R"), performer("S")],
        series: [{ id: "g", name: "Daily", parts: [{ index: 1, sceneId: "p" }, { index: 2, sceneId: "p2" }] }] as unknown as LibraryInput["series"],
      },
    );
    l.scenes[3].lastPlayedAt = "2025-01-01T00:00:00Z";
    const w = performerWeights(l, NOW);
    assert.deepEqual(l.scenes.map(w), [8, 8, 4, 2, 1]);
  });
  it("draws in proportion to the weights, from the injected random source", () => {
    const l = lib([clip("a", undefined), clip("b", undefined, { performerIds: ["Q"] })], {
      performers: [performer("P"), { ...performer("Q"), favorite: true }],
    });
    const i = input(l); // 2 : 4
    assert.equal(drawClip(i, () => 0)?.id, "a");
    assert.equal(drawClip(i, () => 0.33)?.id, "a");
    assert.equal(drawClip(i, () => 0.34)?.id, "b");
    assert.equal(drawClip(i, () => 0.999)?.id, "b");
  });
  it("works with a single performer", () => {
    const i = input(lib([clip("a"), clip("b"), clip("c")]));
    assert.deepEqual([0, 0.5, 0.9].map((x) => drawClip(i, () => x)?.id), ["a", "b", "c"]);
  });
});
