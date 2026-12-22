import { test } from "node:test";
import assert from "node:assert/strict";
import { eyeCheck } from "../../src/player/eyeCheck.ts";
import type { GazeSample } from "../../src/gaze/types.ts";

const many = (n: number, f: (i: number) => GazeSample["eyes"]): GazeSample[] =>
  Array.from({ length: n }, (_, i) => ({ t: i, x: 0, y: 0, valid: true, eyes: f(i) }));

test("eyeCheck: both eyes steady", () => {
  const v = eyeCheck(many(100, () => ({ left: true, right: true, distanceMm: 624 })));
  assert.equal(v.good, true);
  assert.equal(v.text, "Left eye 100 % · right eye 100 % · 62 cm away");
  assert.equal(v.advice, undefined);
});

test("eyeCheck: advice follows what is wrong", () => {
  assert.match(eyeCheck([]).text, /No data/);
  const rare = eyeCheck(many(100, (i) => ({ left: i < 4, right: false })));
  assert.equal(rare.text, "Left eye 4 % · right eye 0 %");
  assert.match(rare.advice!, /tilt it/);
  assert.match(eyeCheck(many(10, (i) => ({ left: i < 5, right: true, distanceMm: 400 }))).advice!, /too close/);
  assert.match(eyeCheck(many(10, (i) => ({ left: i < 5, right: true, distanceMm: 1100 }))).advice!, /too far/);
});
