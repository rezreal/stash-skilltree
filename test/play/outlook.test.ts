import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scene } from "../core/fixtures.ts";
import { buildCommit } from "../../src/play/commit.ts";
import {
  answeringPrompt,
  attentionLimits,
  attentionRoomSec,
  ON_TRACK,
  OUTLOOK_HOLD_MS,
  OUTLOOK_START,
  promptsRoom,
  sessionOutlook,
  STOP_SETTLE_MS,
  watchOutlook,
  type Outlook,
  type OutlookContext,
  type OutlookWatch,
  type PendingPrompt,
} from "../../src/play/outlook.ts";
import { createSession, sessionQuality, step } from "../../src/play/session.ts";
import { DEFAULT_POLICY, type PromptResult, type RuleName, type SessionState, type WatchPolicy } from "../../src/play/types.ts";
import { createPromptRunner } from "../../src/prompts/runner.ts";
import type { PromptSpec } from "../../src/prompts/types.ts";
import { pendingPrompts } from "../../src/session/checksWiring.ts";
import { loopWorthSaving } from "../../src/session/controller.ts";

const NONE: OutlookContext = { pending: [] };
const policy = (rules: RuleName[], over: Partial<WatchPolicy> = {}): WatchPolicy => ({ ...DEFAULT_POLICY, rules, ...over });

/** a clip of `durationSec` at `at`, with `missed` seconds lost from its start */
function at(durationSec: number, atSec: number, missed: number, p: WatchPolicy = DEFAULT_POLICY, over: Partial<SessionState> = {}): SessionState {
  const s = createSession({ scene: scene("1", [], { durationSec }), policy: p, nowMs: 0 });
  return { ...s, phase: "playing", lastVideoTime: atSec, maxVideoTime: atSec, attended: [{ start: missed, end: atSec }], ...over };
}
const results = (passed: number, missed: number): PromptResult[] => [
  ...Array.from({ length: passed }, (_, i) => ({ markerId: `p${i}`, passed: true })),
  ...Array.from({ length: missed }, (_, i) => ({ markerId: `f${i}`, passed: false })),
];
const ahead = (n: number, over: Partial<PendingPrompt> = {}): PendingPrompt[] =>
  Array.from({ length: n }, (_, i) => ({ markerId: `a${i}`, start: 500 + i, open: false, checkable: true, ...over }));

describe("attention outlook", () => {
  it("room = seconds that may still be missed; warns at half of it, then at 10 s", () => {
    // 10 minutes at 90 %: 60 s may be missed
    assert.ok(Math.abs(attentionRoomSec(at(600, 100, 20))! - 40) < 1e-6);
    assert.equal(sessionOutlook(at(600, 100, 29), NONE).level, "ok");
    assert.deepEqual(sessionOutlook(at(600, 100, 30), NONE), { level: "close", rule: "attention", text: "Attention: 30 seconds left to lose" });
    assert.equal(sessionOutlook(at(600, 100, 49), NONE).level, "close");
    assert.deepEqual(sessionOutlook(at(600, 100, 50), NONE), { level: "danger", rule: "attention", text: "Attention: 10 seconds left to lose" });
    assert.match(sessionOutlook(at(600, 100, 59), NONE).text, /1 second left/);
  });

  it("limits scale: at most a minute on long clips, at least a lapse on short ones", () => {
    const near = (a: { close: number; danger: number }, close: number, danger: number) =>
      assert.ok(Math.abs(a.close - close) < 1e-6 && Math.abs(a.danger - danger) < 1e-6, JSON.stringify(a));
    near(attentionLimits(at(600, 0, 0)), 30, 10);
    near(attentionLimits(at(7200, 0, 0)), 60, 10);
    near(attentionLimits(at(60, 0, 0)), 3, 2);
    near(attentionLimits(at(20, 0, 0)), 1, 1);
  });

  it("exactly at the limit can still pass, a tick below can't", () => {
    const limit = sessionOutlook(at(600, 100, 60), NONE);
    assert.equal(limit.failed, undefined);
    assert.equal(limit.level, "danger");
    assert.match(limit.text, /no time left/);
    assert.equal(sessionOutlook(at(600, 100, 60.25), NONE).failed, "attention-below-threshold");
  });

  it("a prompt replay can win missed time back: no failure while one may come", () => {
    // attended to 90, missed 90..152 with a prompt at 140..150 on screen
    const s = at(600, 152, 0, DEFAULT_POLICY, { attended: [{ start: 0, end: 90 }] });
    const replay = [{ markerId: "a", start: 140, open: true, checkable: true, replayTo: 139 }];
    assert.equal(sessionOutlook(s, NONE).failed, "attention-below-threshold");
    const saved = sessionOutlook(s, { pending: replay });
    assert.equal(saved.failed, undefined);
    assert.match(saved.text, /only a prompt replay/);
    // a replay of the last second doesn't bring enough
    assert.equal(sessionOutlook(s, { pending: [{ ...replay[0]!, replayTo: 151 }] }).failed, "attention-below-threshold");
    // prompts far ahead don't matter: that time is still to come anyway
    assert.equal(sessionOutlook(s, { pending: ahead(3, { replayTo: 499 }) }).failed, "attention-below-threshold");
  });

  it("unknown duration: warns by the share so far, never fails", () => {
    const early = at(0, 50, 45);
    assert.equal(sessionOutlook(early, NONE).level, "ok");
    const s = at(0, 100, 50);
    const o = sessionOutlook(s, NONE);
    assert.equal(o.level, "close");
    assert.equal(o.failed, undefined);
    assert.match(o.text, /50% so far, needs 90%/);
    assert.equal(attentionRoomSec(s), undefined);
  });
});

describe("prompts outlook", () => {
  const P = policy(["prompts"]);
  const with_ = (passed: number, missed: number, over: Partial<SessionState> = {}) => at(600, 100, 0, P, { prompts: results(passed, missed), ...over });

  it("counts how many more may be missed", () => {
    // 12 prompts at 75 %: 3 may be missed
    assert.equal(promptsRoom(with_(1, 0), { pending: ahead(11) }).misses, 3);
    assert.equal(sessionOutlook(with_(1, 0), { pending: ahead(11) }).level, "ok");
    assert.equal(sessionOutlook(with_(1, 1), { pending: ahead(10) }).level, "ok");
    assert.deepEqual(sessionOutlook(with_(1, 2), { pending: ahead(9) }), { level: "close", rule: "prompts", text: "Two more missed prompts fail this clip" });
    assert.deepEqual(sessionOutlook(with_(1, 3), { pending: ahead(8) }), { level: "danger", rule: "prompts", text: "One more missed prompt fails this clip" });
    assert.equal(sessionOutlook(with_(1, 4), { pending: ahead(7) }).failed, "prompts-below-threshold");
  });

  it("exactly at the limit can still pass", () => {
    // 3 of 4 = 75 %
    assert.equal(sessionOutlook(with_(0, 1), { pending: ahead(3) }).failed, undefined);
    assert.equal(sessionOutlook(with_(0, 1), { pending: ahead(2) }).failed, "prompts-below-threshold");
  });

  it("stays quiet where every prompt is needed but none was missed, until the last try", () => {
    assert.equal(sessionOutlook(with_(0, 0), { pending: ahead(3) }).level, "ok");
    const [a, ...rest] = ahead(3);
    const firstTry = { ...a!, open: true, replayTo: 499 };
    assert.equal(sessionOutlook(with_(0, 0), { pending: [firstTry, ...rest] }).level, "ok");
    const { replayTo: _gone, ...lastTry } = firstTry;
    assert.equal(sessionOutlook(with_(0, 0), { pending: [lastTry, ...rest] }).text, "Missing this prompt fails this clip");
    assert.equal(sessionOutlook(with_(0, 0), { pending: [{ ...lastTry, checkable: false }, ...rest] }).level, "ok");
  });

  it("missing all that is left would still pass: nothing to warn about", () => {
    assert.equal(sessionOutlook(with_(6, 1), { pending: ahead(1) }).level, "ok");
    assert.equal(sessionOutlook(with_(3, 1), NONE).level, "ok");
  });

  it("uncheckable prompts: not in the room shown, but never a false failure", () => {
    // 0 of 1, three more ahead that can't be checked right now: one could come back
    const s = with_(0, 1);
    const o = sessionOutlook(s, { pending: ahead(3, { checkable: false }) });
    assert.equal(o.failed, undefined);
    assert.equal(o.level, "danger");
    assert.match(o.text, /can be checked now/);
    // decided without them (they are never reported) it fails, as evaluateRules says at the end
    assert.equal(sessionOutlook(s, NONE).failed, "prompts-below-threshold");
    assert.equal(step(s, { type: "ended", nowMs: 1 }).abortReason, "prompts-below-threshold");
    // nothing scored at all passes, there and here
    assert.equal(sessionOutlook(with_(0, 0), { pending: ahead(2, { checkable: false }) }).level, "ok");
  });

  it("mail drafts can't be missed; prompts after the clip's end never come", () => {
    assert.equal(sessionOutlook(with_(2, 1), { pending: ahead(1, { sure: true }) }).level, "ok");
    assert.equal(sessionOutlook(with_(0, 1), { pending: ahead(3, { start: 700 }) }).failed, "prompts-below-threshold");
    // the player knows a longer duration than stash
    assert.equal(sessionOutlook(with_(0, 1), { pending: ahead(3, { start: 700 }), durationSec: 800 }).failed, undefined);
    assert.equal(sessionOutlook(with_(0, 1), { pending: ahead(3, { start: 700 }), durationSec: Infinity }).failed, "prompts-below-threshold");
  });

  it("a miss that runs again is not final", () => {
    const s = with_(0, 1);
    assert.equal(sessionOutlook(s, { pending: [{ markerId: "f0", start: 90, open: true, checkable: true }] }).failed, undefined);
  });

  it("agrees with evaluateRules: never fails a session that some outcome of the rest would pass", () => {
    for (let passed = 0; passed <= 5; passed++)
      for (let missed = 0; missed <= 5; missed++)
        for (let left = 0; left <= 4; left++) {
          const s = with_(passed, missed);
          let passable = false;
          for (let ok = 0; ok <= left; ok++)
            for (let bad = 0; bad + ok <= left; bad++) {
              const prompts = [...s.prompts, ...ahead(ok).map((p) => ({ markerId: p.markerId, passed: true })), ...ahead(bad).map((p) => ({ markerId: `x${p.markerId}`, passed: false }))];
              passable ||= step({ ...s, prompts }, { type: "ended", nowMs: 1 }).phase === "complete";
            }
          assert.equal(sessionOutlook(s, { pending: ahead(left) }).failed === undefined, passable, `${passed}/${missed}/${left}`);
        }
  });
});

describe("track and exposure", () => {
  it("track only warns: close to the threshold, stronger near the end", () => {
    const P = policy(["track"]);
    const o = (track: number | undefined, atSec: number) => sessionOutlook(at(600, atSec, 0, P, track !== undefined ? { track } : {}), NONE);
    assert.equal(o(undefined, 590).level, "ok");
    assert.equal(o(0.76, 100).level, "ok");
    assert.equal(o(0.72, 100).level, "close");
    assert.equal(o(0.3, 100).level, "close");
    assert.equal(o(0.3, 500).level, "danger");
    assert.match(o(0.3, 599).text, /30% so far, needs 70%/);
    assert.equal(o(0, 600).failed, undefined);
  });

  it("exposure never warns or stops, and a loop keeps its minutes whatever its prompts", () => {
    assert.deepEqual(sessionOutlook(at(600, 599, 0, policy(["exposure"], { minMinutes: 600 })), { pending: [], loop: true }), ON_TRACK);
    const s = at(600, 100, 0, policy(["exposure", "prompts"]), { prompts: results(0, 3), exposureSec: 90 });
    const o = sessionOutlook(s, { pending: [], loop: true });
    assert.equal(o.failed, undefined);
    assert.equal(o.level, "close");
    assert.match(o.text, /minutes still count/);
    assert.equal(loopWorthSaving(s, true), true);
  });
});

describe("several rules", () => {
  it("shows the one closest to failing, a certain failure first", () => {
    const P = policy(["attention", "prompts", "track"]);
    const s = at(600, 100, 35, P, { prompts: results(0, 1), track: 0.72 });
    // attention close (25 of 60 s left), prompts on their last miss
    assert.equal(sessionOutlook(s, { pending: ahead(3) }).rule, "prompts");
    assert.equal(sessionOutlook({ ...s, prompts: [] }, NONE).rule, "track");
    assert.equal(sessionOutlook({ ...s, prompts: [], track: 0.9 }, NONE).rule, "attention");
    assert.equal(sessionOutlook({ ...s, attended: [{ start: 70, end: 100 }] }, { pending: ahead(3) }).failed, "attention-below-threshold");
  });

  it("nothing to say before the start and after the end", () => {
    for (const phase of ["ready", "aborted", "complete"] as const) {
      assert.deepEqual(sessionOutlook(at(600, 300, 290, DEFAULT_POLICY, { phase }), NONE), ON_TRACK);
    }
  });
});

describe("watchOutlook", () => {
  const close: Outlook = { level: "close", rule: "attention", text: "30" };
  const danger: Outlook = { level: "danger", rule: "prompts", text: "one more" };
  const failed: Outlook = { level: "danger", rule: "prompts", text: "lost", failed: "prompts-below-threshold" };

  it("worse shows at once, better only after a while, numbers follow", () => {
    let w = watchOutlook(OUTLOOK_START, close, 0, false);
    assert.equal(w.shown, close);
    const next = { ...close, text: "29" };
    w = watchOutlook(w, next, 250, false);
    assert.equal(w.shown.text, "29");
    w = watchOutlook(w, danger, 500, false);
    assert.equal(w.shown, danger);
    w = watchOutlook(w, ON_TRACK, 1000, false);
    assert.equal(w.shown, danger);
    // back in between: the wait starts over
    w = watchOutlook(w, danger, 2000, false);
    w = watchOutlook(w, ON_TRACK, 3000, false);
    w = watchOutlook(w, ON_TRACK, 3000 + OUTLOOK_HOLD_MS - 1, false);
    assert.equal(w.shown, danger);
    w = watchOutlook(w, ON_TRACK, 3000 + OUTLOOK_HOLD_MS, false);
    assert.equal(w.shown, ON_TRACK);
  });

  it("a wavering track score doesn't flicker", () => {
    const track: Outlook = { level: "close", rule: "track", text: "Track" };
    let w: OutlookWatch = OUTLOOK_START;
    for (let i = 0; i < 40; i++) {
      w = watchOutlook(w, i % 4 < 2 ? track : ON_TRACK, i * 1000, false);
      assert.equal(w.shown, ON_TRACK);
    }
  });

  it("stops once the failure lasted, not while something is open", () => {
    let w = watchOutlook(OUTLOOK_START, failed, 0, true);
    w = watchOutlook(w, failed, 60_000, true);
    assert.equal(w.stop, undefined);
    w = watchOutlook(w, failed, 60_250, false);
    assert.equal(w.stop, undefined);
    assert.equal(watchOutlook(w, danger, 60_500, false).failedSinceMs, undefined);
    assert.equal(watchOutlook(w, failed, 60_250 + STOP_SETTLE_MS, false).stop, "prompts-below-threshold");
  });
});

// --- whole clips: the session, the real prompt runner and the outlook, as the hook runs them ---------------

const say = (id: string, start: number, over: Partial<PromptSpec> = {}): PromptSpec => ({ markerId: id, check: "repeat", start, end: start + 5, title: "yes", holdSec: 0, ...over });

function run(opts: {
  durationSec?: number;
  rules?: RuleName[];
  prompts?: PromptSpec[];
  /** the phrase is said in this window (second = after a replay) */
  answer?: (id: string, second: boolean) => boolean;
  attending?: (t: number, second: boolean) => boolean;
  checkable?: (id: string) => boolean;
  keepWatching?: boolean;
}) {
  const D = opts.durationSec ?? 100;
  const p = policy(opts.rules ?? ["attention", "prompts"]);
  const sc = scene("1", [], { durationSec: D });
  let s = step(createSession({ scene: sc, policy: p, nowMs: 0 }), { type: "play", nowMs: 0 });
  const runner = createPromptRunner(opts.prompts ?? []);
  const checkable = (id: string) => opts.checkable?.(id) ?? true;
  let w = OUTLOOK_START;
  let now = 0;
  let t = 0;
  let furthest = 0;
  const stops: { t: number; reason: string }[] = [];
  const levels = new Set<string>();
  while (t < D) {
    now += 250;
    t = Math.min(D, t + 0.25);
    const second = t < furthest;
    furthest = Math.max(furthest, t);
    s = step(s, { type: "tick", nowMs: now, videoTime: t, attending: opts.attending?.(t, second) ?? true, playing: true });
    // the checks run only while the session does
    if (s.phase !== "aborted") {
      for (const q of runner.progress()) {
        if (q.phase === "active" && opts.answer?.(q.spec.markerId, q.replays > 0)) runner.feedSpeech({ text: "yes", t: now, final: true });
      }
      const ev = runner.update({ videoTime: t, nowMs: now });
      for (const r of ev.results) if (checkable(r.markerId)) s = step(s, { type: "prompt", result: r });
      for (const q of ev.requests) t = q.to;
      const pending = pendingPrompts(runner.progress(), (spec) => (checkable(spec.markerId) ? undefined : "off"));
      w = watchOutlook(w, sessionOutlook(s, { pending, durationSec: D }), now, answeringPrompt(pending));
      levels.add(w.shown.level);
    }
    if (w.stop && s.phase !== "aborted") {
      stops.push({ t, reason: w.stop });
      s = step(s, { type: "abort", reason: w.stop, nowMs: now, early: true });
      if (!opts.keepWatching) break;
      s = step(s, { type: "keepWatching" });
    }
  }
  if (t >= D) {
    for (const r of runner.finish({ nowMs: now }).results) if (checkable(r.markerId)) s = step(s, { type: "prompt", result: r });
    s = step(s, { type: "ended", nowMs: now });
  }
  return { s, stops, levels, scene: sc, policy: p };
}

describe("whole clips", () => {
  const four = [say("a", 10), say("b", 30), say("c", 50), say("d", 70)];

  it("a passed clip: no stop, no warning, full quality", () => {
    const r = run({ prompts: four, answer: () => true });
    assert.equal(r.s.phase, "complete");
    assert.deepEqual(r.stops, []);
    assert.deepEqual([...r.levels], ["ok"]);
    assert.equal(r.s.early, undefined);
    assert.ok(sessionQuality(r.s) > 0.99);
  });

  it("a miss that the replay makes good never stops the clip", () => {
    const r = run({ prompts: four, answer: (id, second) => second });
    assert.equal(r.s.phase, "complete");
    assert.deepEqual(r.stops, []);
  });

  it("stops after the second final miss, once its replay is over", () => {
    const r = run({ prompts: four, answer: (id) => id === "c" || id === "d" });
    assert.equal(r.stops.length, 1);
    assert.equal(r.stops[0]!.reason, "prompts-below-threshold");
    assert.ok(r.stops[0]!.t >= 35 && r.stops[0]!.t < 37.5, `at ${r.stops[0]!.t}`);
    assert.equal(r.s.phase, "aborted");
    assert.equal(r.s.early, true);
  });

  it("time missed during a prompt is won back by its replay: no stop", () => {
    // 14 of the 10 s that may be missed are gone by the prompt's end; its replay wins 10 back
    const spec = say("a", 20, { end: 29 });
    const miss = (t: number, second: boolean) => second || t < 15 || t > 29;
    // the grace period would pause the clip here; this drives the rule itself
    const r = run({ prompts: [spec], answer: (_id, second) => second, attending: miss });
    assert.deepEqual(r.stops, []);
    assert.equal(r.s.phase, "complete");
    // the same loss without a replay to come stops it
    const lost = run({ prompts: [{ ...spec, replay: false }], answer: () => true, attending: miss });
    assert.equal(lost.stops[0]?.reason, "attention-below-threshold");
    assert.ok(lost.stops[0]!.t > 29, "not while the prompt is answered");
  });

  it("uncheckable prompts don't stop a clip that then passes", () => {
    const r = run({ prompts: four, answer: () => false, checkable: () => false });
    assert.deepEqual(r.stops, []);
    assert.equal(r.s.phase, "complete");
  });

  it("track and exposure play to the end", () => {
    const track = run({ rules: ["track", "exposure"] });
    assert.deepEqual(track.stops, []);
    const s = step(step(at(100, 99, 0, policy(["track"])), { type: "track", score: 0 }), { type: "ended", nowMs: 1 });
    assert.equal(s.abortReason, "track-below-threshold");
    assert.equal(s.early, undefined);
  });

  it("keep watching: stops once, and nothing counts through to the end", () => {
    const r = run({ prompts: four, answer: () => false, keepWatching: true });
    assert.equal(r.stops.length, 1);
    assert.equal(r.s.phase, "aborted");
    assert.equal(r.s.unscored, true);
    assert.equal(r.s.abortReason, "prompts-below-threshold");
    assert.equal(sessionQuality(r.s), 0);
    assert.equal(loopWorthSaving(r.s, true), false);
    const ledger = { earned: 0, spent: 0, paid: 0, balance: 0, entries: [] };
    assert.throws(() => buildCommit(r.s, r.scene, r.policy, { days: 0, bonus: 1, activeToday: false }, ledger, "2024-06-01T12:00:00.000Z"));
    // every later event leaves it as it is
    for (const e of [
      { type: "tick", nowMs: 1e6, videoTime: 90, attending: true, playing: true },
      { type: "prompt", result: { markerId: "a", passed: true } },
      { type: "spend", event: { markerId: "x", amount: 5, at: 1, accepted: true } },
      { type: "play", nowMs: 1e6 },
      { type: "ended", nowMs: 1e6 },
      { type: "abort", reason: "user" },
    ] as const) {
      assert.deepEqual(step(r.s, e), r.s);
    }
  });

  it("keepWatching only follows an early stop", () => {
    const s = at(100, 10, 0);
    assert.equal(step(s, { type: "keepWatching" }).unscored, undefined);
    const stopped = step(s, { type: "abort", reason: "user" });
    assert.equal(step(stopped, { type: "keepWatching" }).unscored, undefined);
  });
});
