import { test } from "node:test";
import assert from "node:assert/strict";
import type { MarkerInput, NodeKey, NodeProgress, Progress, SceneInput, Visibility } from "../../src/core/types.ts";
import { DEFAULT_POLICY, type ShortPick, type ShortResult, type WatchPolicy } from "../../src/play/types.ts";
import {
  abortReasonText,
  blockedText,
  chronologyText,
  checkChips,
  costBadge,
  earnText,
  isExposureOnly,
  ledgerAmount,
  ledgerLabel,
  loopTimeText,
  newlyCompleted,
  newlyVisible,
  phaseView,
  previousExposure,
  promptMarkers,
  promptsNeeded,
  reasonsText,
  recentEntries,
  runLabel,
  seriesPartLabel,
  seriesStateView,
  seriesSummaryLine,
  shortNoticeText,
  shortPickLabel,
  timeLeft,
  watchButtonLabel,
} from "../../src/player/view.ts";
import type { SeriesInput } from "../../src/core/types.ts";

const policy = (extra: Partial<WatchPolicy> = {}): WatchPolicy => ({ ...DEFAULT_POLICY, ...extra });
const marker = (id: string, check?: MarkerInput["check"]): MarkerInput => ({ id, title: "", seconds: 0, check });

test("checkChips: policy rules first, then prompt kinds in a fixed order", () => {
  assert.deepEqual(checkChips(policy(), []), ["attention"]);
  assert.deepEqual(
    checkChips(policy({ rules: ["attention", "prompts"] }), [
      marker("1", "spend"),
      marker("2", "gaze"),
      marker("3", "repeat"),
      marker("4", "gaze"),
      marker("5"),
    ]),
    ["attention", "repeat-after-me", "look-at prompts", "spend prompt"],
  );
  assert.deepEqual(checkChips(policy({ rules: ["exposure"], minMinutes: 60 }), []), ["loop · 60 min"]);
  assert.deepEqual(checkChips(policy({ rules: ["attention", "track"] }), []), ["attention", "track"]);
  // without the prompts rule only spend prompts apply
  assert.deepEqual(checkChips(policy(), [marker("1", "gaze"), marker("2", "spend")]), ["attention", "spend prompt"]);
});

test("reasonsText makes sentences", () => {
  assert.equal(
    reasonsText(["counts toward Deepening L3 (2 of 3)", " next Fixation scene for this performer ", "", "done!"]),
    "Counts toward Deepening L3 (2 of 3). Next Fixation scene for this performer. Done!",
  );
  assert.equal(reasonsText([]), "");
});

test("cost badge, earn line and button label", () => {
  assert.equal(costBadge({ price: 0, spendCost: 0 }), undefined);
  assert.equal(costBadge({ price: 60, spendCost: 0 }), "opens for 60");
  assert.equal(costBadge({ price: 0, spendCost: 30 }), "spend 30");
  assert.equal(costBadge({ price: 60, spendCost: 30 }), "opens for 60 · spend 30");
  assert.equal(earnText({ estimatedEarn: 11.6, spendCost: 0 }), "earns ~12");
  assert.equal(earnText({ estimatedEarn: 12, spendCost: 30 }), "earns ~12 · asks you to spend 30");
  assert.equal(watchButtonLabel({ price: 0 }), "Watch");
  assert.equal(watchButtonLabel({ price: 60 }), "Pay 60 & watch");
  assert.match(blockedText({ node: "triggers:2", cost: 120, balance: 85 }), /^Triggers L2 costs 120 and you have 85\./);
});

const prog = (state: NodeProgress["state"]): NodeProgress => ({ state, completed: 0, need: 2 });

test("newlyVisible and newlyCompleted compare before and after", () => {
  const before = new Map<NodeKey, Visibility>([
    ["a:0", "shown"],
    ["a:1", "hidden"],
    ["b:0", "hidden"],
  ]);
  const after = new Map<NodeKey, Visibility>([
    ["a:0", "shown"],
    ["a:1", "ahead"],
    ["b:0", "gate"],
    ["c:0", "shown"],
    ["d:0", "hidden"],
  ]);
  assert.deepEqual(newlyVisible(before, after), ["a:1", "b:0", "c:0"]);
  const pb: Progress = new Map([
    ["a:0", prog("open")],
    ["a:1", prog("complete")],
  ]);
  const pa: Progress = new Map([
    ["a:0", prog("complete")],
    ["a:1", prog("complete")],
    ["b:0", prog("open")],
  ]);
  assert.deepEqual(newlyCompleted(pb, pa), ["a:0"]);
});

test("ledger helpers", () => {
  const scenes = new Map<string, SceneInput>([
    [
      "s1",
      {
        id: "s1",
        title: "Trainer clip",
        durationSec: 60,
        performerIds: [],
        tagIds: [],
        interactive: false,
        completions: 1,
        earned: 10,
        spent: 0,
        markers: [],
      },
    ],
  ]);
  assert.equal(ledgerLabel({ at: "x", amount: 38, kind: "earned", sceneId: "s1" }, scenes), "Trainer clip");
  assert.equal(ledgerLabel({ at: "x", amount: 50, kind: "spent", sceneId: "s1" }, scenes), "Spent in Trainer clip");
  assert.equal(ledgerLabel({ at: "x", amount: 60, kind: "paid", node: "triggers:1" }, scenes), "Opened Triggers L1");
  assert.equal(ledgerLabel({ at: "x", amount: 5, kind: "earned", sceneId: "gone" }, scenes), "Scene gone");
  assert.equal(ledgerAmount({ at: "x", amount: 50, kind: "spent" }), -50);
  assert.equal(ledgerAmount({ at: "x", amount: 60, kind: "paid" }), -60);
  assert.equal(ledgerAmount({ at: "x", amount: 12, kind: "earned" }), 12);
  const recent = recentEntries(
    [
      { at: "2026-01-01", amount: 1, kind: "earned" },
      { at: "2026-03-01", amount: 3, kind: "earned" },
      { at: "2026-02-01", amount: 2, kind: "earned" },
    ],
    2,
  );
  assert.deepEqual(recent.map((e) => e.amount), [3, 2]);
});

test("player helpers", () => {
  assert.equal(isExposureOnly(policy({ rules: ["exposure"] })), true);
  assert.equal(isExposureOnly(policy({ rules: ["exposure", "prompts"] })), true);
  assert.equal(isExposureOnly(policy({ rules: ["attention"] })), false);
  assert.equal(isExposureOnly(policy({ rules: ["exposure", "track"] })), false);
  assert.equal(promptsNeeded(policy({ promptsMin: 0.75 }), 6), 5);
  assert.equal(promptsNeeded(policy({ promptsMin: 0.75 }), 4), 3);
  assert.equal(promptsNeeded(policy(), 0), 0);
  assert.deepEqual(promptMarkers([marker("1", "spend"), marker("2", "gaze"), marker("3")]).map((m) => m.id), ["2"]);
  assert.equal(abortReasonText("user"), "You stopped the clip.");
  assert.equal(abortReasonText("inattention-timeout"), "You were away from the video for too long.");
  assert.equal(abortReasonText(undefined), "The session was stopped.");
  assert.equal(phaseView("paused", policy(), "attention").label, "Paused");
  assert.equal(phaseView("paused", policy(), "user").tone, "muted");
  assert.equal(phaseView("playing", policy(), "spend").label, "Spend prompt");
  const s = { id: "x" } as SceneInput;
  assert.equal(previousExposure(s), 0);
  assert.equal(previousExposure({ ...s, exposureSec: 120 } as SceneInput), 120);
});

const daily = (reset: SeriesInput["reset"] = "start"): SeriesInput => ({
  groupId: "g",
  name: "Morning",
  mode: "daily",
  reset,
  parts: [1, 2, 3, 4].map((i) => ({ sceneId: `s${i}`, index: i })),
});

test("series card labels", () => {
  assert.equal(seriesPartLabel({ state: "due", run: 2, nextPart: { sceneId: "s3", number: 3 } }, 4), "part 3 of 4");
  assert.equal(runLabel(3), "3-day run");
  assert.equal(runLabel(0), "no run yet");
  const now = Date.parse("2024-05-10T20:00:00Z");
  assert.equal(timeLeft("2024-05-11T02:00:01Z", now), "6:00:01");
  assert.equal(timeLeft("2024-05-10T20:05:00Z", now), "05:00");
  assert.equal(timeLeft("2024-05-10T19:00:00Z", now), "00:00");
  assert.equal(timeLeft(undefined, now), undefined);
});

test("seriesStateView: one line per state, countdown when due", () => {
  const now = Date.parse("2024-05-10T20:00:00Z");
  const next = (number: number) => ({ sceneId: `s${number}`, number });
  assert.deepEqual(seriesStateView(daily(), { state: "due", run: 2, nextPart: next(3), deadline: "2024-05-11T02:00:00Z" }, now), {
    text: "due today — resets if missed",
    tone: "orange",
    countdown: "6:00:00 left",
  });
  assert.equal(seriesStateView(daily("step_back"), { state: "due", run: 2, nextPart: next(3) }, now).text, "due today — steps back a part if missed");
  assert.equal(
    seriesStateView(daily(), { state: "done-today", run: 2, nextPart: next(3) }, now).text,
    "done for today — part 3 unlocks tomorrow",
  );
  assert.equal(seriesStateView(daily(), { state: "broken", run: 0, nextPart: next(1) }, now).text, "run broken — starts again at part 1");
  assert.equal(
    seriesStateView(daily("step_back"), { state: "broken", run: 2, nextPart: next(3) }, now).text,
    "run broken — stepped back to part 3",
  );
  assert.equal(seriesStateView(daily(), { state: "not-started", run: 0, nextPart: next(1) }, now).text, "start any day");
});

test("seriesSummaryLine", () => {
  assert.equal(seriesSummaryLine(daily(), { state: "done-today", run: 3, nextPart: { sceneId: "s4", number: 4 } }), "Morning: part 3 of 4 · 3-day run");
  assert.equal(seriesSummaryLine(daily(), { state: "finished", run: 4 }), "Morning: finished · all 4 parts in a 4-day run");
});

test("chronologyText names the waiting clip only when it is open", () => {
  const titles: Record<string, string> = { a: "First clip", b: "Second" };
  const t = (id: string) => titles[id];
  assert.equal(
    chronologyText({ performerId: "p", nextSceneIds: ["a"], locked: false }, "Ann", t),
    "Ann's clips are watched in date order: “First clip” comes first.",
  );
  assert.match(chronologyText({ performerId: "p", nextSceneIds: ["a", "b"], locked: false }, "Ann", t), /2 earlier clips come first/);
  const locked = chronologyText({ performerId: "p", nextSceneIds: ["a"], locked: true }, "Ann", t);
  assert.ok(!locked.includes("First clip"));
  assert.match(locked, /behind a level that isn't open yet/);
});

test("short on time: badges and the line above the picks", () => {
  const pick = (extra: Partial<ShortPick> = {}): ShortPick => ({
    kind: "continue", sceneId: "1", node: "a:0", spendCost: 0, price: 0, estimatedEarn: 1, reasons: [], fits: true, repeat: false, ...extra,
  });
  const res = (extra: Partial<ShortResult> = {}): ShortResult => ({ limitSec: 600, picks: [], switches: [], ...extra });
  const name = () => "Mona";
  assert.equal(shortPickLabel(pick(), name), "Continue");
  assert.equal(shortPickLabel(pick({ performerId: "2" }), name), "Next with Mona");
  assert.equal(shortPickLabel(pick({ repeat: true }), name), "Repeat");

  assert.equal(shortNoticeText(res({ picks: [pick()], current: { sceneId: "9", playSec: 500 } }), "Ann", false), undefined);
  assert.equal(shortNoticeText(res({ picks: [pick({ performerId: "2" })] }), undefined, false), undefined);
  assert.equal(
    shortNoticeText(res({ picks: [pick({ performerId: "2" })], current: { sceneId: "9", playSec: 2530 } }), "Ann", false),
    "Ann's next clip takes 42:10. This one fits into 10 min with another performer.",
  );
  assert.match(shortNoticeText(res({ picks: [pick({ performerId: "2" })], current: { sceneId: "9" } }), "Ann", false)!, /length .* is unknown/);
  assert.equal(
    shortNoticeText(res({ shortest: pick({ fits: false, playSec: 860 }), repeat: pick({ repeat: true }) }), "Ann", false),
    "No new clip fits into 10 min, but one you have watched before does. The shortest new one takes 14:20.",
  );
  assert.match(shortNoticeText(res(), "Ann", true)!, /^Apart from the daily series above/);

  assert.equal(loopTimeText(300, 300), undefined);
  assert.equal(loopTimeText(1800, 300), "Loop: needs 30:00 of listening");
});
