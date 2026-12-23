import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { interest, library, performer, scene, spendMarker, trigger } from "../core/fixtures.ts";
import { buildGraph, computeProgress, computeVisibility, triggerEdges } from "../../src/core/index.ts";
import type { LibraryInput, SceneInput } from "../../src/core/types.ts";
import { computeLedger, playSeconds } from "../../src/play/economy.ts";
import { dailySeriesCards, describeNode, gatePrice, openClips, startPerformers, suggest, suggestShort, topicLabel } from "../../src/play/suggest.ts";
import type { SuggestInput } from "../../src/play/suggest.ts";
import { DEFAULT_POLICY } from "../../src/play/types.ts";

const done = { completedAt: "2024-02-01T00:00:00Z", completions: 1 };

// Dates follow performer chronology: P's next clips in line are r5 and f1
// (2024-01-03, r4 comes after them), every new clip of Q is dated 2024-01-01.
function base(extraScenes: SceneInput[] = [], balanceScenes = 100): LibraryInput {
  return library({
    performers: [performer("P"), performer("Q")],
    interestTags: [
      interest("tr0", "relax", 0),
      interest("tr1", "relax", 1),
      interest("tf0", "fixation", 0),
      interest("td0", "deepening", 0, { requires: "$60" }),
      interest("tb0", "breath", 0),
    ],
    scenes: [
      scene("r1", ["tr0"], { performerIds: ["P"], ...done, earned: balanceScenes / 2 }),
      scene("r2", ["tr0"], { performerIds: ["P"], ...done, earned: balanceScenes / 2 }),
      scene("r3", ["tr0"], { performerIds: ["Q"] }),
      scene("r4", ["tr1"], { performerIds: ["P"], date: "2024-01-05" }),
      scene("r5", ["tr1"], { performerIds: ["P"], date: "2024-01-03" }),
      scene("r6", ["tr1"], { performerIds: ["Q"] }),
      scene("f1", ["tf0"], { performerIds: ["P"], date: "2024-01-03" }),
      scene("f2", ["tf0"], { performerIds: ["Q"] }),
      scene("d1", ["td0"], { performerIds: ["Q"] }),
      scene("b1", ["tb0"], { performerIds: ["Q"] }),
      scene("b2", ["tb0"], { performerIds: ["Q"] }),
      ...extraScenes,
    ],
  });
}

function input(lib: LibraryInput, extra: Partial<SuggestInput> = {}): SuggestInput {
  const graph = buildGraph(lib);
  const progress = computeProgress(graph);
  return {
    graph,
    progress,
    visibility: computeVisibility(graph, progress),
    library: lib,
    policyTags: [],
    ledger: computeLedger(lib),
    streak: { days: 0, bonus: 1, activeToday: false },
    edges: triggerEdges(lib),
    ...extra,
  };
}

const replace = (lib: LibraryInput, id: string, patch: Partial<SceneInput>): LibraryInput => ({
  ...lib,
  scenes: lib.scenes.map((s) => (s.id === id ? { ...s, ...patch } : s)),
});

describe("describe helpers", () => {
  it("labels topics and nodes", () => {
    assert.equal(topicLabel("body scan"), "Body Scan");
    assert.equal(describeNode("deepening:3"), "Deepening L3");
  });
});

describe("suggest", () => {
  it("continue in the deepest topic, explore a new topic", () => {
    const r = suggest(input(base(), { performerId: "P" }));
    assert.equal(r.performerId, "P");
    assert.equal(r.blocked, undefined);
    assert.deepEqual(
      r.options.map((o) => [o.kind, o.sceneId, o.node]),
      [
        ["continue", "r5", "relax:1"],
        ["explore", "f1", "fixation:0"],
      ],
    );
    assert.deepEqual(r.options[0].reasons, ["counts toward Relax L1 (0 of 2 done)", "next Relax scene for this performer"]);
    assert.deepEqual(r.options[1].reasons, ["first Fixation scene for this performer", "counts toward Fixation L0 (0 of 2 done)"]);
    assert.equal(r.options[0].estimatedEarn, 8);
    assert.equal(r.options[0].price, 0);
  });

  it("switches rank other performers by shared topics, then open scenes", () => {
    const r = suggest(input(base(), { performerId: "P" }));
    assert.equal(r.switches.length, 1);
    assert.equal(r.switches[0].performerId, "Q");
    assert.deepEqual([...r.switches[0].sharedTopics].sort(), ["fixation", "relax"]);
    // r6, f2, b1, b2 (d1 is behind a gate, r3 is in a complete node)
    assert.equal(r.switches[0].openScenes, 4);
  });

  it("never suggests unaffordable clips; blocked continue becomes earn", () => {
    let lib = base();
    lib = replace(lib, "r4", { markers: [spendMarker("m4", "150")] });
    lib = replace(lib, "r5", { markers: [spendMarker("m5", "pay 200")] });
    lib = replace(lib, "f2", { interactive: true, durationSec: 1200 });
    const r = suggest(input(lib, { performerId: "P" }));
    // r4 (150) is behind r5 in P's chronology, so only r5 (200) counts
    assert.deepEqual(r.blocked, { node: "relax:1", cost: 200, balance: 100 });
    assert.deepEqual(
      r.options.map((o) => [o.kind, o.sceneId]),
      [
        ["earn", "f2"],
        ["explore", "f1"],
      ],
    );
    assert.ok(r.options[0].reasons.includes("high effort: interactive"));
    assert.ok(r.options[0].reasons.includes("toward Relax L1 (needs 200, you have 100)"));
    for (const o of r.options) assert.ok(o.spendCost + o.price <= 100);
  });

  it("an affordable scene in the same node is taken before blocking", () => {
    // r7 shares r5's date, so both are next in line for P; r4 (later) is not
    const lib = replace(base([scene("r7", ["tr1"], { performerIds: ["P"], date: "2024-01-03" })]), "r5", {
      markers: [spendMarker("m5", "150")],
    });
    const r = suggest(input(lib, { performerId: "P" }));
    assert.equal(r.blocked, undefined);
    assert.equal(r.options[0].sceneId, "r7");
  });

  it("gate nodes are candidates with a price when affordable", () => {
    const lib = base([scene("d2", ["td0"], { performerIds: ["P"], date: "2024-01-03" })]);
    // P has no fixation scene in this variant
    const noF = { ...lib, scenes: lib.scenes.filter((s) => s.id !== "f1") };
    const inp = input(noF, { performerId: "P" });
    assert.equal(gatePrice(inp.graph, inp.progress, "deepening:0"), 60);
    const r = suggest(inp);
    const explore = r.options.find((o) => o.kind === "explore");
    assert.ok(explore);
    assert.equal(explore.sceneId, "d2");
    assert.equal(explore.price, 60);
    assert.ok(explore.reasons.includes("opens Deepening L0 for 60"));
  });

  it("an unaffordable gate blocks and is replaced by earn", () => {
    const lib = base([scene("d2", ["td0"], { performerIds: ["P"], date: "2024-01-03" })], 50);
    const noF = { ...lib, scenes: lib.scenes.filter((s) => s.id !== "f1") };
    const r = suggest(input(noF, { performerId: "P" }));
    assert.deepEqual(r.blocked, { node: "deepening:0", cost: 60, balance: 50 });
    assert.ok(!r.options.some((o) => o.sceneId === "d2"));
    assert.deepEqual(r.options.map((o) => o.kind), ["continue", "earn"]);
  });

  it("low balance offers earn as the second option", () => {
    const r = suggest(input(base([], 10), { performerId: "P" }));
    assert.deepEqual(r.options.map((o) => o.kind), ["continue", "earn"]);
    assert.notEqual(r.options[0].sceneId, r.options[1].sceneId);
    assert.ok(r.options[1].reasons.includes("your balance is low (10)"));
    // three options when asked for them
    const r3 = suggest(input(base([], 10), { performerId: "P", max: 3 }));
    assert.deepEqual(r3.options.map((o) => o.kind), ["continue", "earn", "explore"]);
    assert.equal(new Set(r3.options.map((o) => o.sceneId)).size, 3);
  });

  it("earn may repeat a completed scene with decay", () => {
    let lib = base([], 10);
    lib = replace(lib, "r1", { interactive: true, durationSec: 3600 });
    const r = suggest(input(lib, { performerId: "P" }));
    const earn = r.options.find((o) => o.kind === "earn");
    assert.ok(earn);
    assert.equal(earn.sceneId, "r1");
    assert.equal(earn.node, "relax:0");
    assert.ok(earn.reasons.includes("repeat, reward ×0.5"));
  });

  it("trigger: a used scene waits for its installed scene", () => {
    const lib = base();
    lib.triggerTags.push(trigger("ti", "x", "installed"), trigger("tu", "x", "used"));
    lib.interestTags.push(interest("tl2", "relax", 2));
    // installer sits in a locked node, the user scene would be P's next relax scene;
    // the installer is undated (outside the chronology, the trigger edge stays
    // hard) and the user scene shares r5's date (both next in line), sorting first
    lib.scenes.push(scene("inst", ["tl2", "ti"], { performerIds: ["P"], date: undefined }));
    lib.scenes.push(scene("a-use", ["tr1", "tu"], { performerIds: ["P"], date: "2024-01-03" }));
    let r = suggest(input(lib, { performerId: "P" }));
    assert.equal(r.options[0].sceneId, "r5");
    // once the installer is completed, the user scene comes first
    const lib2 = replace(lib, "inst", done);
    r = suggest(input(lib2, { performerId: "P" }));
    assert.equal(r.options[0].sceneId, "a-use");
    assert.ok(r.options[0].reasons.includes('uses the "x" trigger installed earlier'));
  });

  it("trigger: a scene using two triggers needs an installer completed for each", () => {
    const lib = base();
    lib.triggerTags.push(
      trigger("txi", "x", "installed"),
      trigger("txu", "x", "used"),
      trigger("tyi", "y", "installed"),
      trigger("tyu", "y", "used"),
    );
    lib.interestTags.push(interest("tl2", "relax", 2));
    lib.scenes.push(scene("instX", ["tl2", "txi"], { performerIds: ["P"], date: "2023-01-01", ...done }));
    // instY undated, the user scene next in line with r5 (see above)
    lib.scenes.push(scene("instY", ["tl2", "tyi"], { performerIds: ["P"], date: undefined }));
    lib.scenes.push(scene("a-use", ["tr1", "txu", "tyu"], { performerIds: ["P"], date: "2024-01-03" }));
    // only x is installed: the scene stays out everywhere
    let r = suggest(input(lib, { performerId: "P", max: 5 }));
    assert.ok(!r.options.some((o) => o.sceneId === "a-use"));
    assert.equal(r.options[0].sceneId, "r5");
    // both installed: it comes first
    r = suggest(input(replace(lib, "instY", done), { performerId: "P" }));
    assert.equal(r.options[0].sceneId, "a-use");
  });

  it("without a performer picks the one with most open scenes", () => {
    const r = suggest(input(base()));
    assert.equal(r.performerId, "Q");
    assert.equal(r.options[0].kind, "continue");
    assert.equal(r.options[0].sceneId, "r6");
    assert.ok(r.switches.every((s) => s.performerId !== "Q"));
    assert.deepEqual(r.switches.map((s) => s.performerId), ["P"]);
  });

  it("nothing to suggest returns no options", () => {
    const lib = library({ interestTags: [interest("t", "a", 0)], scenes: [scene("s", ["t"], { ...done, earned: 100 })] });
    const r = suggest(input(lib));
    assert.deepEqual(r.options, []);
    assert.deepEqual(r.switches, []);
    // with a low balance a repeat is still offered to earn
    const poor = library({ interestTags: [interest("t", "a", 0)], scenes: [scene("s", ["t"], done)] });
    assert.deepEqual(suggest(input(poor)).options.map((o) => [o.kind, o.sceneId]), [["earn", "s"]]);
  });
});

describe("startPerformers", () => {
  it("lists performers with new scenes in open entry nodes", () => {
    const lib = base();
    const { max: _m, performerId: _p, ...rest } = input(lib);
    const list = startPerformers(rest);
    assert.deepEqual(
      list.map((p) => [p.performerId, p.entryScenes, [...p.topics].sort(), p.firstDate]),
      [
        ["Q", 3, ["breath", "fixation"], "2024-01-01"],
        ["P", 1, ["fixation"], "2024-01-03"],
      ],
    );
  });
});

describe("performer chronology", () => {
  const withLevel2 = (extra: SceneInput[], balanceScenes = 100) => {
    const lib = base(extra, balanceScenes);
    lib.interestTags.push(interest("tl2", "relax", 2));
    return lib;
  };

  it("later clips of a performer are not offered; same-date clips are", () => {
    const r = suggest(input(base(), { performerId: "P", max: 5 }));
    const ids = r.options.map((o) => o.sceneId);
    assert.ok(ids.includes("r5") && ids.includes("f1"));
    assert.ok(!ids.includes("r4"));
    assert.equal(r.chronology, undefined);
  });

  it("the best continue clip held back by an earlier clip in an open node: reason, not locked", () => {
    const lib = replace(base(), "r5", { date: "2024-01-04" });
    const r = suggest(input(lib, { performerId: "P" }));
    assert.equal(r.options[0].kind, "continue");
    assert.equal(r.options[0].sceneId, "f1");
    assert.deepEqual(r.chronology, { sceneId: "r5", performerId: "P", nextSceneIds: ["f1"], locked: false });
  });

  it("a performer whose next clip is in a locked level is stalled: locked reason, no switch, no start", () => {
    const lib = withLevel2([scene("early", ["tl2"], { performerIds: ["P"], date: "2023-01-01" })]);
    const r = suggest(input(lib, { performerId: "P", max: 5 }));
    assert.ok(!r.options.some((o) => o.kind === "continue"));
    assert.ok(!r.options.some((o) => ["r4", "r5", "f1"].includes(o.sceneId)));
    assert.deepEqual(r.chronology, { sceneId: "r5", performerId: "P", nextSceneIds: ["early"], locked: true });
    // P has nothing to watch now: not on the start screen, not offered as a switch
    const { max: _m, performerId: _p, ...rest } = input(lib);
    assert.deepEqual(startPerformers(rest).map((p) => p.performerId), ["Q"]);
    assert.ok(!suggest(input(lib, { performerId: "Q" })).switches.some((s) => s.performerId === "P"));
  });

  it("earn may still repeat a completed clip of a stalled performer", () => {
    let lib = withLevel2([scene("early", ["tl2"], { performerIds: ["P"], date: "2023-01-01" })], 10);
    lib = replace(lib, "r1", { interactive: true, durationSec: 3600 });
    const r = suggest(input(lib, { performerId: "P" }));
    const earn = r.options.find((o) => o.kind === "earn");
    assert.ok(earn);
    assert.equal(earn.sceneId, "r1");
  });

  it("a clip with two performers waits until it is next in line for both", () => {
    // pq is P's earliest new clip, but Q still has clips from 2024-01-01
    const lib = base([scene("pq", ["tr1"], { performerIds: ["P", "Q"], date: "2024-01-02" })]);
    const r = suggest(input(lib, { performerId: "P", max: 5 }));
    assert.ok(!r.options.some((o) => ["pq", "r5", "f1"].includes(o.sceneId)));
    assert.equal(r.chronology?.sceneId, "pq");
    assert.equal(r.chronology?.performerId, "Q");
    assert.deepEqual(r.chronology?.nextSceneIds, ["b1", "b2", "d1", "f2", "r3", "r6"]);
    assert.equal(r.chronology?.locked, false);
    // Q can still switch in with the clips in line; pq is not counted
    assert.equal(r.switches.find((s) => s.performerId === "Q")?.openScenes, 4);
    // once Q has caught up (all earlier clips watched), pq comes up for P
    let caught = lib;
    for (const id of ["b1", "b2", "d1", "f2", "r3", "r6"]) caught = replace(caught, id, done);
    const r2 = suggest(input(caught, { performerId: "P" }));
    assert.equal(r2.options[0].sceneId, "pq");
    assert.equal(r2.chronology, undefined);
  });

  it("switches and start screen only list performers with a clip in line", () => {
    // Q's earliest clip sits in a locked level: Q is stalled
    const lib = withLevel2([scene("qlock", ["tl2"], { performerIds: ["Q"], date: "2023-01-01" })]);
    const r = suggest(input(lib, { performerId: "P" }));
    assert.deepEqual(r.switches, []);
    const { max: _m, performerId: _p, ...rest } = input(lib);
    assert.deepEqual(startPerformers(rest).map((p) => p.performerId), ["P"]);
  });
});

describe("suggestShort", () => {
  const short = (lib: LibraryInput, minutes: number, extra: Partial<SuggestInput> = {}) =>
    suggestShort({ ...input(lib, extra), limitSec: minutes * 60 });
  const ids = (list: { sceneId: string }[]) => list.map((p) => p.sceneId);
  /** every clip gets the length given for it, else 40 min */
  const lengths = (lib: LibraryInput, min: Record<string, number>): LibraryInput => ({
    ...lib,
    scenes: lib.scenes.map((s) => ({ ...s, durationSec: (min[s.id] ?? 40) * 60 })),
  });

  it("offers the current performer's clips within the limit, the limit itself included", () => {
    const lib = lengths(base(), { r5: 25, f1: 10, f2: 5 });
    const r = short(lib, 10, { performerId: "P" });
    assert.deepEqual(ids(r.picks), ["f1"]);
    assert.equal(r.picks[0].playSec, 600);
    assert.equal(r.picks[0].fits, true);
    assert.equal(r.picks[0].performerId, undefined);
    assert.deepEqual(r.current, { sceneId: "f1", playSec: 600 });
    assert.equal(r.shortest, undefined);
    assert.equal(r.repeat, undefined);
    // the switch row counts only what fits
    assert.deepEqual(r.switches.map((s) => [s.performerId, s.openScenes]), [["Q", 1]]);
    assert.deepEqual(ids(short(lib, 30, { performerId: "P" }).picks), ["r5", "f1"]);
    assert.deepEqual(ids(short(replace(lib, "f1", { durationSec: 601 }), 10, { performerId: "P" }).picks), ["f2"]);
  });

  it("never skips ahead in the date order to find something short", () => {
    // r4 (2024-01-05) is short but comes after r5 and f1
    const r = short(lengths(base(), { r4: 3 }), 10, { performerId: "P" });
    assert.deepEqual(r.picks, []);
    assert.notEqual(r.shortest?.sceneId, "r4");
  });

  it("the current performer's clip is too long: other performers' clips, one each, naming the switch", () => {
    const lib = lengths(base([scene("z1", ["tf0"], { performerIds: ["Z"] })]), { f2: 8, b1: 6, z1: 9 });
    lib.performers.push(performer("Z"));
    const r = short(lib, 10, { performerId: "P" });
    assert.deepEqual(r.picks.map((p) => [p.sceneId, p.performerId]), [["b1", "Q"], ["z1", "Z"]]);
    assert.deepEqual(r.current, { sceneId: "r5", playSec: 2400 });
    assert.deepEqual(r.switches.map((s) => [s.performerId, s.openScenes]), [["Q", 2], ["Z", 1]]);
  });

  it("a clip with several performers has to be next in line for all of them", () => {
    const lib = lengths(base([scene("pq", ["tr1"], { performerIds: ["P", "Q"], date: "2024-01-02" })]), { pq: 4 });
    assert.deepEqual(short(lib, 10, { performerId: "P" }).picks, []);
    let caught = lib;
    for (const id of ["b1", "b2", "d1", "f2", "r3", "r6"]) caught = replace(caught, id, done);
    const r = short(caught, 10, { performerId: "P" });
    // it is P's own next clip, so nothing switches
    assert.deepEqual(r.picks.map((p) => [p.sceneId, p.performerId]), [["pq", undefined]]);
  });

  it("offers a new clip left over in a complete node: it is next in line", () => {
    const r = short(lengths(base(), { r3: 5 }), 10, { performerId: "Q" });
    assert.deepEqual(ids(r.picks), ["r3"]);
  });

  it("nothing fits: the shortest available clip with its length, and a repeat that fits", () => {
    const lib = lengths(base(), { r5: 25, b2: 22, r1: 8, r2: 30 });
    const r = short(lib, 10, { performerId: "P" });
    assert.deepEqual(r.picks, []);
    assert.deepEqual([r.shortest?.sceneId, r.shortest?.playSec, r.shortest?.fits, r.shortest?.performerId], ["b2", 1320, false, "Q"]);
    assert.deepEqual([r.repeat?.sceneId, r.repeat?.repeat, r.repeat?.kind], ["r1", true, "earn"]);
    assert.ok(r.repeat?.reasons.includes("repeat, reward ×0.5"));
    // a new clip that fits keeps repeats out
    assert.equal(short(lib, 30, { performerId: "P" }).repeat, undefined);
  });

  it("only watched clips left, none short: the shortest of them", () => {
    let lib = lengths(base(), { r2: 20 });
    lib = { ...lib, scenes: lib.scenes.map((s) => ({ ...s, ...done })) };
    const r = short(lib, 10, { performerId: "P" });
    assert.deepEqual([r.shortest?.sceneId, r.shortest?.repeat, r.repeat], ["r2", true, undefined]);
  });

  it("an unknown length never counts as short", () => {
    const lib = lengths(base(), { f1: 0, r6: 50 });
    const r = short(lib, 30, { performerId: "P" });
    assert.deepEqual(r.picks, []);
    // known lengths win over the unknown one
    assert.notEqual(r.shortest?.sceneId, "f1");
    // no length known at all: still a clip, marked as unknown
    const none = { ...lib, scenes: lib.scenes.map((s) => ({ ...s, durationSec: 0 })) };
    const u = short(none, 30, { performerId: "P" });
    assert.deepEqual([u.picks.length, u.shortest?.sceneId, u.shortest?.playSec, u.shortest?.fits], [0, "r5", undefined, false]);
  });

  it("unaffordable clips stay out, however short", () => {
    const lib = replace(lengths(base(), { f1: 5 }), "f1", { markers: [spendMarker("m", "500")] });
    assert.ok(!ids(short(lib, 10, { performerId: "P" }).picks).includes("f1"));
  });

  it("the start screen: clips of any performer, naming them", () => {
    const r = short(lengths(base(), { f1: 5, f2: 5 }), 10);
    assert.deepEqual(r.picks.map((p) => [p.sceneId, p.performerId]).sort(), [["f1", "P"], ["f2", "Q"]]);
    assert.equal(r.current, undefined);
  });

  it("a due series part that is too long is no pick, but keeps its card", () => {
    const now = new Date(2024, 1, 2, 12);
    const lib = lengths(
      base([
        scene("s1", ["tf0"], { completedAt: new Date(2024, 1, 1, 12).toISOString(), completions: 1 }),
        scene("s2", ["tf0"]),
        scene("s3", ["tf0"]),
      ]),
      { s2: 45, s3: 5 },
    );
    lib.series = [{ groupId: "g", name: "G", mode: "daily", reset: "start", parts: ["s1", "s2", "s3"].map((sceneId) => ({ sceneId })) }];
    const r = short(lib, 10, { now });
    // s3 is short but not today's part
    assert.deepEqual(r.picks, []);
    const cards = dailySeriesCards({ library: lib, ledger: computeLedger(lib), now });
    assert.deepEqual(cards.map((c) => [c.status.state, c.status.nextPart?.sceneId]), [["due", "s2"]]);
    // today's part is a pick like any clip once it fits
    assert.deepEqual(ids(short(replace(lib, "s2", { durationSec: 300 }), 10, { now }).picks), ["s2"]);
  });

  it("a loop counts the listening it still needs", () => {
    const loop = { ...DEFAULT_POLICY, rules: ["exposure" as const], minMinutes: 30 };
    const s = scene("l", [], { durationSec: 300 });
    assert.equal(playSeconds(s, loop), 1800);
    assert.equal(playSeconds({ ...s, exposureSec: 1500 }, loop), 300);
    assert.equal(playSeconds({ ...s, exposureSec: 1800 }, loop), 300);
    assert.equal(playSeconds(s, DEFAULT_POLICY), 300);
    assert.equal(playSeconds({ ...s, durationSec: 0 }, loop), undefined);
    const lib = lengths(base(), { f1: 5 });
    lib.scenes = lib.scenes.map((x) => (x.id === "f1" ? { ...x, tagIds: [...x.tagIds, "pol"] } : x));
    const policyTags = [{ id: "pol", name: "loop", rules: ["exposure" as const], minMinutes: 30 }];
    assert.deepEqual(short(lib, 10, { performerId: "P", policyTags }).picks, []);
    assert.equal(short(lib, 30, { performerId: "P", policyTags }).picks[0].playSec, 1800);
  });

  it("the normal suggestions don't look at a limit", () => {
    const lib = lengths(base(), { f1: 5 });
    const inp = input(lib, { performerId: "P" });
    assert.deepEqual(suggest({ ...inp, limitSec: 600 } as SuggestInput), suggest(inp));
    assert.deepEqual(ids(suggest(inp).options), ["r5", "f1"]);
  });
});

describe("openClips", () => {
  it("open levels only, in chronology, including completed clips", () => {
    // tr1 is open, td0 costs coins, P's r4 comes after r5 and f1
    const open = openClips(input(base()));
    for (const id of ["r1", "r5", "f1", "b1"]) assert.ok(open.has(id), id);
    for (const id of ["d1", "r4"]) assert.equal(open.has(id), false, id);
  });
  it("a library clip without a level needs only the other conditions", () => {
    const lib = base([scene("s1", []), scene("s2", [], { performerIds: ["P"], date: "2024-02-01" })]);
    const open = openClips(input(lib));
    assert.ok(open.has("s1"));
    assert.equal(open.has("s2"), false); // P's earlier clips come first
  });
});
