import { test } from "node:test";
import assert from "node:assert/strict";
import { failHint, failText, noPunishmentText } from "../../src/player/punishView.ts";

const st = (fails: number, extra = {}) => ({ fails, ...extra });

test("what a failed clip did", () => {
  assert.equal(failText(st(2), 3, false), "Failed clips in a row: 2 of 3");
  assert.match(failText(st(0, { sceneId: "7" }), 3, false), /^3 failed clips in a row: a punishment video is waiting/);
  assert.match(failText(st(0, { sceneId: "7" }), 1, false), /^A failed clip: /);
  assert.match(failText(st(0), 3, false), /no clip can be drawn/);
});

test("what a failed try at the punishment did", () => {
  assert.equal(failText(st(0, { sceneId: "7" }), 3, true), "Your punishment stays until you pass it.");
  assert.equal(failText(st(0), 3, true), "This punishment is already done.");
});

test("hints", () => {
  assert.match(failHint(3), /^3 failed clips in a row draw/);
  assert.match(noPunishmentText({ clips: [], tagged: 0, excluded: 0 })!, /No clip has the punishment tag/);
  assert.match(noPunishmentText({ clips: [], tagged: 2, excluded: 2 })!, /loop or asks for coins/);
});
