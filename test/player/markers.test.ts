import { test } from "node:test";
import assert from "node:assert/strict";
import type { MarkerInput } from "../../src/core/types.ts";
import {
  clampSpendAmount,
  DEFAULT_WINDOW_SEC,
  freeSpendDefault,
  markerWindow,
  missedSpends,
  parseChosenSpend,
  pendingSpend,
  spendAmountFor,
  spendPrompts,
  spentInSession,
} from "../../src/player/markers.ts";

const m = (id: string, seconds: number, extra: Partial<MarkerInput> = {}): MarkerInput => ({
  id,
  title: "",
  seconds,
  ...extra,
});

test("markerWindow uses end_seconds or a default length", () => {
  assert.deepEqual(markerWindow(m("a", 10, { endSeconds: 18 })), { start: 10, end: 18 });
  assert.deepEqual(markerWindow(m("a", 10)), { start: 10, end: 10 + DEFAULT_WINDOW_SEC });
  // an end before the start is ignored
  assert.deepEqual(markerWindow(m("a", 10, { endSeconds: 5 }), 4), { start: 10, end: 14 });
});

test("spendPrompts parses amounts and skips unreadable ones", () => {
  const prompts = spendPrompts([
    m("b", 30, { check: "spend", title: "pay 80 coins" }),
    m("a", 10, { check: "spend", title: "$50", endSeconds: 14 }),
    m("c", 40, { check: "spend", title: "no amount" }),
    m("d", 50, { check: "gaze", title: "20" }),
  ]);
  assert.deepEqual(
    prompts.map((p) => [p.marker.id, p.amount, p.window.start, p.window.end]),
    [
      ["a", 50, 10, 14],
      ["b", 80, 30, 30 + DEFAULT_WINDOW_SEC],
    ],
  );
});

test("pendingSpend and missedSpends respect decisions", () => {
  const prompts = spendPrompts([
    m("a", 10, { check: "spend", title: "50", endSeconds: 14 }),
    m("b", 30, { check: "spend", title: "20", endSeconds: 35 }),
  ]);
  assert.equal(pendingSpend(prompts, [], 9), undefined);
  assert.equal(pendingSpend(prompts, [], 12)?.marker.id, "a");
  const decided = [{ markerId: "a", amount: 50, at: 12, accepted: true }];
  assert.equal(pendingSpend(prompts, decided, 12), undefined);
  assert.deepEqual(missedSpends(prompts, [], 13), []);
  assert.deepEqual(missedSpends(prompts, [], 14).map((p) => p.marker.id), ["a"]);
  // seeking over both: both are missed unless decided
  assert.deepEqual(missedSpends(prompts, decided, 60).map((p) => p.marker.id), ["b"]);
});

test("spentInSession counts accepted spends only", () => {
  assert.equal(
    spentInSession([
      { markerId: "a", amount: 50, at: 1, accepted: true },
      { markerId: "b", amount: 20, at: 2, accepted: false },
      { markerId: "c", amount: 5, at: 3, accepted: true },
    ]),
    55,
  );
});

test("spendPrompts: a \"?\" or \"any\" title is a free spend asking at least 1", () => {
  const prompts = spendPrompts([
    m("a", 10, { check: "spend", title: " ? " }),
    m("b", 20, { check: "spend", title: "ANY" }),
    m("c", 30, { check: "spend", title: "40" }),
  ]);
  assert.deepEqual(
    prompts.map((p) => [p.marker.id, p.amount, p.free ?? false]),
    [
      ["a", 1, true],
      ["b", 1, true],
      ["c", 40, false],
    ],
  );
});

test("free spend amounts: default, clamping, typed input", () => {
  assert.equal(freeSpendDefault(100), 10);
  assert.equal(freeSpendDefault(7), 7);
  assert.equal(freeSpendDefault(0), 1);
  assert.equal(clampSpendAmount(500, 120), 120);
  assert.equal(clampSpendAmount(0, 120), 1);
  assert.equal(clampSpendAmount(12.7, 120), 12);
  assert.equal(clampSpendAmount(NaN, 120), 1);
  assert.equal(clampSpendAmount(5, 3.5), 3);
  assert.equal(parseChosenSpend(" 25 ", 100), 25);
  assert.equal(parseChosenSpend("100", 100), 100);
  assert.equal(parseChosenSpend("101", 100), undefined);
  assert.equal(parseChosenSpend("0", 100), undefined);
  assert.equal(parseChosenSpend("2.5", 100), undefined);
  assert.equal(parseChosenSpend("-3", 100), undefined);
  assert.equal(parseChosenSpend("", 100), undefined);
});

test("spendAmountFor: fixed prompts keep their amount; free ones record the chosen one", () => {
  assert.equal(spendAmountFor({ amount: 40 }, 99, 1000), 40);
  assert.equal(spendAmountFor({ amount: 1, free: true }, 25, 1000), 25);
  assert.equal(spendAmountFor({ amount: 1, free: true }, 5000, 1000), 1000);
  // nothing chosen (headset, declined, timed out): the dialog's default
  assert.equal(spendAmountFor({ amount: 1, free: true }, undefined, 1000), 10);
  assert.equal(spendAmountFor({ amount: 1, free: true }, undefined, 4), 4);
});
