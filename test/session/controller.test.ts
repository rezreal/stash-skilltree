import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scene } from "../core/fixtures.ts";
import {
  bannerNotice,
  findTreeScene,
  isViewerPause,
  loopWorthSaving,
  playerRequest,
  ruleResults,
  scoreChipView,
  spendDeadlineMs,
  spendWindowSec,
  viewPauseCause,
  wantsPauseLock,
} from "../../src/session/controller.ts";
import { DEFAULT_POLICY, type RuleName } from "../../src/play/types.ts";
import { createSession } from "../../src/play/session.ts";

describe("isViewerPause", () => {
  it("only cause other, while the session runs and no spend prompt holds the video", () => {
    assert.equal(isViewerPause("other", { phase: "playing" }, false), true);
    assert.equal(isViewerPause("other", { phase: "grace" }, false), true);
    for (const cause of ["plugin", "seek", "end"] as const) assert.equal(isViewerPause(cause, { phase: "playing" }, false), false);
    assert.equal(isViewerPause("other", { phase: "playing" }, true), false);
    assert.equal(isViewerPause("other", { phase: "complete" }, false), false);
    assert.equal(isViewerPause("other", { phase: "aborted" }, false), false);
  });
});

describe("spend prompt window", () => {
  it("is the marker window clamped to 5..60 s", () => {
    assert.equal(spendWindowSec({ window: { start: 10, end: 12 } }), 5);
    assert.equal(spendWindowSec({ window: { start: 10, end: 30 } }), 20);
    assert.equal(spendWindowSec({ window: { start: 0, end: 600 } }), 60);
    assert.equal(spendDeadlineMs({ window: { start: 10, end: 30 } }, 1000), 21_000);
  });
});

describe("wantsPauseLock", () => {
  it("follows allowUserPause while the session runs", () => {
    assert.equal(wantsPauseLock(DEFAULT_POLICY, "playing"), true);
    assert.equal(wantsPauseLock(DEFAULT_POLICY, "ready"), true);
    assert.equal(wantsPauseLock({ allowUserPause: true }, "playing"), false);
    assert.equal(wantsPauseLock(DEFAULT_POLICY, "complete"), false);
    assert.equal(wantsPauseLock(DEFAULT_POLICY, "aborted"), false);
    assert.equal(wantsPauseLock(undefined, "playing"), false);
    assert.equal(wantsPauseLock(DEFAULT_POLICY, undefined), false);
  });
});

describe("viewPauseCause", () => {
  it("spend first, then who paused", () => {
    assert.equal(viewPauseCause("spend", "inattention"), "spend");
    assert.equal(viewPauseCause("mail", "user"), "mail");
    assert.equal(viewPauseCause(undefined, "user"), "user");
    assert.equal(viewPauseCause(undefined, "inattention"), "attention");
    assert.equal(viewPauseCause(undefined, undefined), undefined);
  });
});

describe("findTreeScene", () => {
  it("looks in the graph, then the library", () => {
    const a = scene("1", []);
    const b = scene("2", []);
    const data = { graph: { scenes: new Map([["1", a]]) }, library: { scenes: [a, b] } };
    assert.equal(findTreeScene(data, "1"), a);
    assert.equal(findTreeScene(data, "2"), b);
    assert.equal(findTreeScene(data, "3"), undefined);
  });
});

describe("playerRequest", () => {
  const base = { phase: "playing" as const, pauseRequested: false, resumeRequested: false };
  it("maps the one-shot flags onto the player", () => {
    assert.equal(playerRequest({ ...base, phase: "paused", pauseRequested: true }, false, false), "pause");
    assert.equal(playerRequest({ ...base, pauseRequested: true }, true, false), undefined);
    assert.equal(playerRequest({ ...base, resumeRequested: true }, true, false), "play");
    assert.equal(playerRequest({ ...base, resumeRequested: true }, true, true), undefined);
    assert.equal(playerRequest({ ...base, resumeRequested: true }, false, false), undefined);
    assert.equal(playerRequest({ ...base, phase: "aborted", resumeRequested: true }, true, false), undefined);
  });
});

describe("bannerNotice", () => {
  const input = { phase: "playing" as const, held: false, pauseAttemptRecent: false, graceText: "Look back", exposureOnly: false };
  it("picks the most urgent notice", () => {
    assert.equal(bannerNotice(input), undefined);
    assert.deepEqual(bannerNotice({ ...input, phase: "grace" }), { text: "Look back", tone: "warning" });
    assert.equal(bannerNotice({ ...input, phase: "grace", pauseAttemptRecent: true })?.text.startsWith("Pausing"), true);
    assert.equal(bannerNotice({ ...input, phase: "ready" })?.tone, "info");
    assert.match(bannerNotice({ ...input, phase: "ready", exposureOnly: true })?.text ?? "", /loop/);
  });
  it("the hint shows only while the clip plays undisturbed", () => {
    const hint = "Look at the centre of the spiral";
    assert.deepEqual(bannerNotice({ ...input, hint }), { text: hint, tone: "info" });
    assert.equal(bannerNotice({ ...input, hint, phase: "grace" })?.text, "Look back");
    assert.equal(bannerNotice({ ...input, hint, held: true }), undefined);
    assert.equal(bannerNotice({ ...input, hint, phase: "paused" }), undefined);
  });
  it("test mode says nothing is saved", () => {
    assert.match(bannerNotice({ ...input, phase: "ready", test: true })?.text ?? "", /Test mode.*nothing is saved/);
    assert.deepEqual(bannerNotice({ ...input, phase: "grace", test: true }), { text: "Look back", tone: "warning" });
  });
  it("stays quiet during spend prompts and after the end", () => {
    assert.equal(bannerNotice({ ...input, phase: "grace", held: true }), undefined);
    assert.equal(bannerNotice({ ...input, phase: "complete", pauseAttemptRecent: true }), undefined);
  });
});

describe("scoreChipView", () => {
  const base = createSession({ scene: scene("1", [], { durationSec: 100 }), policy: DEFAULT_POLICY, nowMs: 0 });
  // at 50 s with 4 s missed: 46 attended, 50 still ahead
  const state = {
    ...base,
    phase: "playing" as const,
    exposureSec: 90,
    priorExposureSec: 600,
    lastVideoTime: 50,
    attended: [{ start: 4, end: 50 }],
    attendedFraction: 0.46,
  };
  it("shows the attended share still reachable for attention clips", () => {
    assert.deepEqual(scoreChipView(state, DEFAULT_POLICY, true), { value: "max 96%", label: "attended at most, needs 90%", tone: "blue", level: "ok" });
    // a glance away is the state label's to say, not the outlook's
    assert.equal(scoreChipView(state, DEFAULT_POLICY, false).tone, "blue");
  });
  it("names the rule at risk; the tone follows the level", () => {
    const close = scoreChipView(state, DEFAULT_POLICY, true, { level: "close", rule: "attention", text: "Attention: 4 seconds left to lose" });
    assert.deepEqual([close.level, close.tone, close.risk], ["close", "orange", "Attention: 4 seconds left to lose"]);
    assert.equal(scoreChipView(state, DEFAULT_POLICY, true, { level: "danger", rule: "prompts", text: "x" }).tone, "red");
  });
  it("once the threshold is out of reach; test mode adds that a real clip would stop", () => {
    const lost = { ...state, attended: [{ start: 12, end: 50 }] };
    const outlook = { level: "danger" as const, rule: "attention" as const, text: "Too much missed", failed: "attention-below-threshold" as const };
    const chip = scoreChipView(lost, DEFAULT_POLICY, true, outlook);
    assert.deepEqual([chip.value, chip.label, chip.risk], ["max 88%", "attended at most, below the 90% needed", "Too much missed"]);
    assert.equal(scoreChipView(lost, DEFAULT_POLICY, true, outlook, true).risk, "Too much missed – a real clip would stop here");
  });
  it("shows exposure minutes for loops", () => {
    const loop = { ...DEFAULT_POLICY, rules: ["exposure" as const], minMinutes: 30 };
    assert.equal(scoreChipView(state, loop, true).value, "11/30 min");
    assert.equal(scoreChipView(state, { ...loop, minMinutes: undefined }, true).value, "11 min");
  });
});

describe("loopWorthSaving", () => {
  it("needs unsaved minutes of a running session", () => {
    assert.equal(loopWorthSaving({ phase: "playing", exposureSec: 30 }, true), true);
    assert.equal(loopWorthSaving({ phase: "paused", exposureSec: 30 }, true), true);
    assert.equal(loopWorthSaving({ phase: "playing", exposureSec: 0.5 }, true), false);
    assert.equal(loopWorthSaving({ phase: "playing", exposureSec: 30 }, false), false);
    assert.equal(loopWorthSaving({ phase: "complete", exposureSec: 30 }, true), false);
  });
});

describe("ruleResults", () => {
  const base = createSession({ scene: scene("1", [], { durationSec: 100 }), policy: DEFAULT_POLICY, nowMs: 0 });
  it("each rule of the policy with the session's thresholds", () => {
    const policy = { ...DEFAULT_POLICY, rules: ["attention", "prompts", "track"] as RuleName[], trackMin: 0.7 };
    const state = {
      ...base,
      policy,
      attendedFraction: 0.95,
      prompts: [
        { markerId: "a", passed: true },
        { markerId: "b", passed: false },
      ],
    };
    const r = ruleResults(state, 3);
    assert.deepEqual(
      r.map((x) => [x.rule, x.passed]),
      [
        ["attention", true],
        ["prompts", false],
        ["track", undefined],
      ],
    );
    assert.equal(r[0].value, "95% / 90%");
    assert.equal(r[1].value, "1 of 2 passed (3 markers) / 75%");
    assert.equal(r[2].value, "not scored");
    assert.equal(ruleResults({ ...state, track: 0.8 }, 3)[2].passed, true);
    assert.equal(ruleResults({ ...state, attendedFraction: 0.5 }, 3)[0].passed, false);
  });
  it("exposure counts stored plus session minutes against the target", () => {
    const policy = { ...DEFAULT_POLICY, rules: ["exposure"] as RuleName[], minMinutes: 10 };
    const r = ruleResults({ ...base, policy, priorExposureSec: 300, exposureSec: 330 }, 0);
    assert.deepEqual(r, [{ rule: "exposure", label: "Exposure", value: "10 / 10 min", passed: true }]);
  });
});
