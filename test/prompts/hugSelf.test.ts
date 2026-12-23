// hug_self from made-up frames of a laptop camera: head, shoulders and hands,
// no hips. Places are in shoulder widths from the middle between the
// shoulders: x to the viewer's right in the picture, y down.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createViewerFrameMapper } from "../../src/perception/viewerFrame.ts";
import { createActionCheck } from "../../src/prompts/actionCheck.ts";
import { modelsFor } from "../../src/prompts/cameraPick.ts";
import { assessPosture, POSTURE_HINTS as H } from "../../src/prompts/posture.ts";
import { POSE } from "../../src/prompts/types.ts";
import type { NormPoint, PromptAction } from "../../src/prompts/types.ts";
import { spec } from "./fixtures.ts";

type XY = readonly [number, number];
interface Arm {
  elbow?: XY;
  wrist: XY;
  knuckles: XY;
  /** visibility of the hand */
  seen?: number;
}
const ASPECT = 4 / 3;
const SW = 0.45;

/** the left arm is on the picture's right (x > 0) */
function person(left: Arm, right: Arm, o: { tilt?: number; hips?: boolean; narrow?: number; mirrored?: boolean } = {}): NormPoint[] {
  const a = ((o.tilt ?? 0) * Math.PI) / 180;
  const pt = ([x0, y0]: XY, visibility = 0.95): NormPoint => {
    const x = x0 * (o.narrow ?? 1) * (o.mirrored ? -1 : 1);
    return { x: 0.5 + ((x * Math.cos(a) - y0 * Math.sin(a)) * SW) / ASPECT, y: 0.6 + (x * Math.sin(a) + y0 * Math.cos(a)) * SW, visibility };
  };
  const p: NormPoint[] = Array.from({ length: 33 }, () => pt([0, 3], 0.05));
  const set = (i: number, at: XY, v?: number) => (p[i] = pt(at, v));
  set(POSE.nose, [0, -0.65]);
  set(POSE.leftEye, [0.08, -0.77]);
  set(POSE.rightEye, [-0.08, -0.77]);
  set(POSE.leftEar, [0.2, -0.7]);
  set(POSE.rightEar, [-0.2, -0.7]);
  set(POSE.mouthLeft, [0.07, -0.55]);
  set(POSE.mouthRight, [-0.07, -0.55]);
  set(POSE.leftShoulder, [0.5, 0]);
  set(POSE.rightShoulder, [-0.5, 0]);
  if (o.hips) {
    set(POSE.leftHip, [0.35, 1.35]);
    set(POSE.rightHip, [-0.35, 1.35]);
  }
  for (const [arm, e, w, i, k] of [
    [left, POSE.leftElbow, POSE.leftWrist, POSE.leftIndex, POSE.leftPinky],
    [right, POSE.rightElbow, POSE.rightWrist, POSE.rightIndex, POSE.rightPinky],
  ] as const) {
    if (arm.elbow) set(e, arm.elbow);
    set(w, arm.wrist, arm.seen);
    set(i, arm.knuckles, arm.seen);
    set(k, arm.knuckles, arm.seen);
  }
  return p;
}
const flip = (a: Arm): Arm => {
  const f = ([x, y]: XY): XY => [-x, y];
  return { ...a, ...(a.elbow ? { elbow: f(a.elbow) } : {}), wrist: f(a.wrist), knuckles: f(a.knuckles) };
};
const both = (left: Arm, o?: Parameters<typeof person>[2]) => person(left, flip(left), o);
const judge = (p: NormPoint[]) => assessPosture("hug_self", p, ASPECT);

const TIGHT: Arm = { elbow: [0.2, 0.6], wrist: [-0.28, 0.22], knuckles: [-0.45, 0.05] };
const LOOSE: Arm = { elbow: [0.4, 0.75], wrist: [-0.3, 0.6], knuckles: [-0.48, 0.48] };
const LAP: Arm = { elbow: [0.6, 0.8], wrist: [0.4, 1.4], knuckles: [0.3, 1.5] };
const THROAT: Arm = { elbow: [0.6, 0.7], wrist: [0.25, 0], knuckles: [0.06, -0.2] };

describe("hug_self", () => {
  it("each hand on the opposite shoulder, loosely on the upper arms, or one of each", () => {
    assert.deepEqual(judge(both(TIGHT)), { state: "in" });
    assert.deepEqual(judge(both(LOOSE)), { state: "in" });
    assert.equal(judge(person(TIGHT, flip(LOOSE))).state, "in", "the left arm higher");
    assert.equal(judge(person(LOOSE, flip(TIGHT))).state, "in", "the right arm higher");
  });

  it("leaning, a mirrored picture, hidden elbows, with or without hips", () => {
    for (const tilt of [-20, 20]) assert.equal(judge(both(TIGHT, { tilt })).state, "in");
    assert.equal(judge(both(LOOSE, { mirrored: true, tilt: 10 })).state, "in");
    assert.equal(judge(both({ wrist: TIGHT.wrist, knuckles: TIGHT.knuckles })).state, "in");
    assert.equal(judge(both(TIGHT, { hips: true })).state, "in");
    assert.equal(judge(both({ ...TIGHT, seen: 0.35 })).state, "in", "hands half hidden");
  });

  it("near misses, with what to change", () => {
    const cases: [string, NormPoint[], string][] = [
      ["on their own shoulders", both({ elbow: [0.7, 0.6], wrist: [0.55, 0.2], knuckles: [0.48, 0] }), H.hug],
      ["folded in front of the chest", both({ elbow: [0.6, 0.7], wrist: [0.08, 0.6], knuckles: [-0.03, 0.5] }), H.hug],
      ["one hand on the throat", person(THROAT, flip(LAP)), H.hug],
      ["both hands on the throat", both(THROAT), H.hug],
      ["one shoulder only", person(TIGHT, flip(LAP)), H.hugOther],
      ["one shoulder, the other hand on the throat", person(TIGHT, flip(THROAT)), H.hugOther],
      ["folded low across the belly", both({ elbow: [0.6, 0.85], wrist: [-0.2, 0.9], knuckles: [-0.4, 0.88] }), H.hugHigher],
      ["typing", both(LAP), H.hug],
      ["on the head", both({ elbow: [0.8, -0.6], wrist: [0.2, -1.1], knuckles: [0.05, -1.2] }), H.hug],
      ["crossed on the head", both({ elbow: [0.5, -0.8], wrist: [-0.2, -1], knuckles: [-0.35, -1] }), H.hug],
    ];
    for (const [what, p, hint] of cases) assert.deepEqual(judge(p), { state: "out", hint }, what);
  });

  it("a hidden hand: can't tell with the other one in place, no hug with the other one elsewhere", () => {
    const hidden = { ...TIGHT, seen: 0.1 };
    assert.deepEqual(judge(person(TIGHT, flip(hidden))), { state: "unknown", hint: H.hugHidden });
    assert.deepEqual(judge(person(hidden, flip(hidden))), { state: "unknown", hint: H.showHands });
    assert.deepEqual(judge(person(LAP, flip(hidden))), { state: "out", hint: H.hug });
    assert.deepEqual(judge(both(TIGHT, { hips: true, narrow: 0.4 })), { state: "unknown", hint: H.faceCamera }, "side-on");
  });

  it("goes by the pose alone", () => assert.deepEqual(modelsFor("hug_self"), { face: false, pose: true }));

  it("getting into the hug, holding it and letting go: only the hug passes, no slap and no hand on the throat", () => {
    const mix = (a: XY, b: XY, k: number): XY => [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])];
    const ease = (k: number) => {
      const c = Math.min(1, Math.max(0, k));
      return c * c * (3 - 2 * c);
    };
    let seed = 7;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.04;
    for (const to of [TIGHT, LOOSE]) {
      for (const moveMs of [250, 500, 1000]) {
        for (const [from, name] of [[LAP, "lap"], [{ elbow: [0.9, 0], wrist: [1, -0.5], knuckles: [1.05, -0.7] } as Arm, "arms wide"]] as const) {
          // the hand model sees the hands too, or not
          for (const model of [true, false]) {
            const mapper = createViewerFrameMapper();
            const checks = (["hug_self", "slap_face", "hand_on_throat"] as PromptAction[]).map((action) => createActionCheck(spec({ check: "action", action })));
            const at = (k: number, late: number): Arm => {
              const e = ease(k - late);
              const j = (p: XY): XY => [p[0] + noise(), p[1] + noise()];
              return { elbow: j(mix(from.elbow!, to.elbow!, e)), wrist: j(mix(from.wrist, to.wrist, e)), knuckles: j(mix(from.knuckles, to.knuckles, e)) };
            };
            for (let t = 0; t < 2 * moveMs + 3000; t += 1000 / 15) {
              const k = t < moveMs + 2500 ? t / moveMs : 1 - (t - moveMs - 2500) / moveMs;
              const pose = person(at(k, 0), flip(at(k, 0.15)));
              const hand = (w: number, i: number): NormPoint[] =>
                Array.from({ length: 21 }, (_, n) => {
                  // wrist, then the fingers on beyond the knuckles
                  const s = n === 0 ? 0 : n < 5 ? 0.6 : 1 + 0.25 * ((n - 5) % 4);
                  return { x: pose[w]!.x + s * (pose[i]!.x - pose[w]!.x), y: pose[w]!.y + s * (pose[i]!.y - pose[w]!.y) };
                });
              const hands = model ? [hand(POSE.leftWrist, POSE.leftIndex), hand(POSE.rightWrist, POSE.rightIndex)] : [];
              const f = mapper.map(t, { poses: [pose], hands, faces: [], aspect: ASPECT });
              for (const c of checks) c.push(f);
            }
            assert.deepEqual(checks.map((c) => c.result().passed), [true, false, false], `from ${name} in ${moveMs} ms, hand model ${model}`);
          }
        }
      }
    }
  });
});
