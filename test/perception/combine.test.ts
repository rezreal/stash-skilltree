import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createBodyCombiner, rotationFrom } from "../../src/perception/combine.ts";
import { createActionCheck } from "../../src/prompts/actionCheck.ts";
import { assessBody, bodyHandPoints, handsApart3D, handToFace3D } from "../../src/prompts/body3d.ts";
import { POSE } from "../../src/prompts/types.ts";
import type { Body3D, PromptAction, ViewerFrame } from "../../src/prompts/types.ts";
import { spec } from "../prompts/fixtures.ts";
import { SITTING, watch, type Camera, type Noise, type P3, type Person } from "./twoViews.ts";

const FRONT: Camera = { yaw: 0, pitch: 15 };
const SIDE: Camera = { yaw: 90, pitch: 20 };
/** wobble of a well-lit picture */
const CALM: Noise = { across: 0.006, depth: 0.03, flat: 0.8 };

const last = (who: () => Person, cams: [Camera, Camera], ms = 3000, noise = CALM) => {
  let f!: ReturnType<typeof watch> extends Generator<infer T> ? T : never;
  for (f of watch(who, cams, { ms, noise }));
  return f;
};
const point = (b: Body3D, name: keyof typeof POSE): P3 => {
  const p = b.points[POSE[name]]!;
  return [p.x, p.y, p.z];
};
const gap = (a: P3, b: P3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** the share of time the check is held, once the cameras are lined up */
function share(action: PromptAction, who: (t: number) => Person, cams: [Camera, Camera], opts: { space?: boolean; hz?: number; alone?: boolean } = {}): number {
  const c = createActionCheck(spec({ check: "action", action, holdSec: 2, start: 0, end: 30 }));
  let on = 0;
  let n = 0;
  for (const f of watch(who, cams, { ms: 9000, noise: CALM, ...(opts.hz ? { hz: opts.hz } : {}) })) {
    const frame: ViewerFrame = { ...f };
    if (opts.alone && f.camera) continue;
    if (opts.space === false || opts.alone) delete frame.body;
    c.push(frame);
    if (f.t < 3000) continue;
    n++;
    if (c.live().state === "in") on++;
  }
  return on / n;
}
const moving = (dir: P3, hz = 2, amp = 0.05) => (t: number): Person => {
  const s = amp * Math.sin((2 * Math.PI * hz * t) / 1000);
  return { ...SITTING, rightWrist: [dir[0] * s, 0.02 + dir[1] * s, -0.2 + dir[2] * s] };
};

describe("turning one body onto the other", () => {
  it("finds a turn exactly from clean points", () => {
    const a: P3[] = [[1, 0, 0], [0, 2, 0], [0, 0, 3], [1, 1, 0]];
    const c = Math.cos(1.1);
    const s = Math.sin(1.1);
    const b = a.map(([x, y, z]): P3 => [c * x + s * z, y, -s * x + c * z]);
    const S = [0, 1, 2].map((i) => [0, 1, 2].map((j) => a.reduce((k, p, n) => k + p[i]! * b[n]![j]!, 0)));
    const R = rotationFrom(S);
    [[c, 0, s], [0, 1, 0], [-s, 0, c]].forEach((row, i) => row.forEach((v, j) => assert.ok(Math.abs(v - R[i]![j]!) < 1e-9)));
  });
});

describe("one body from two cameras", () => {
  it("has the real lengths, with down pointing down though both cameras are tilted", () => {
    for (const yaw of [50, 90, -90, 120]) {
      const f = last(() => SITTING, [FRONT, { yaw, pitch: 25 }]);
      assert.equal(f.state, "combined", `${yaw}`);
      for (const [a, b] of [["leftHip", "leftKnee"], ["leftElbow", "leftWrist"], ["nose", "rightWrist"], ["leftShoulder", "rightHip"]] as const) {
        const real = gap(SITTING[a]!, SITTING[b]!);
        assert.ok(Math.abs(gap(point(f.joined!, a), point(f.joined!, b)) - real) < 0.05, `${yaw} ${a}-${b}`);
      }
      const [s, h] = [point(f.joined!, "leftShoulder"), point(f.joined!, "leftHip")];
      const tilt = (Math.atan2(Math.abs(h[2] - s[2]), h[1] - s[1]) * 180) / Math.PI;
      assert.ok(tilt < 9, `${yaw}: the upright back leans ${tilt.toFixed(1)}°`);
    }
  });

  it("isn't used when both cameras look from a similar side, or from opposite ones", () => {
    assert.equal(last(() => SITTING, [FRONT, { yaw: 15, pitch: 15 }]).state, "same-side");
    assert.equal(last(() => SITTING, [FRONT, { yaw: 178, pitch: 0 }]).joined, undefined);
  });

  it("needs enough of the body in both pictures", () => {
    const hidden = ["leftHip", "rightHip", "leftKnee", "rightKnee", "leftAnkle", "rightAnkle", "leftWrist", "rightWrist", "leftElbow"] as const;
    assert.equal(last(() => SITTING, [FRONT, { ...SIDE, hidden: [...hidden] }]).state, "searching");
  });

  it("a point only one camera sees comes from that one", () => {
    const f = last(() => SITTING, [{ ...FRONT, hidden: ["leftAnkle", "rightAnkle"] }, SIDE]);
    assert.ok(Math.abs(gap(point(f.joined!, "leftKnee"), point(f.joined!, "leftAnkle")) - gap(SITTING.leftKnee!, SITTING.leftAnkle!)) < 0.1);
  });

  it("stops when a camera is moved, and lines up again by itself", () => {
    const c = createBodyCombiner();
    const states: string[] = [];
    let offset = 0;
    for (const yaw of [90, -60]) {
      for (const f of watch(() => SITTING, [FRONT, { yaw, pitch: 20 }], { ms: 6000, noise: CALM })) {
        c.push(f.camera ?? 0, f.t + offset, f.world);
        if (states[states.length - 1] !== c.state) states.push(c.state);
        if (c.state === "disagree") assert.equal(c.body(f.t + offset + 500), undefined);
      }
      offset += 6000;
    }
    assert.deepEqual(states.filter((s) => s !== "searching"), ["combined", "disagree", "combined"]);
  });

  it("a camera that stops leaves no old body behind", () => {
    const c = createBodyCombiner();
    let t = 0;
    for (const f of watch(() => SITTING, [FRONT, SIDE], { ms: 3000, noise: CALM })) c.push(f.camera ?? 0, (t = f.t), f.world);
    assert.ok(c.body(t));
    assert.equal(c.body(t + 1000), undefined);
  });
});

describe("checks with the 3D body", () => {
  it("an outward stroke counts, whether or not either camera sees it from the side", () => {
    for (const cams of [[FRONT, SIDE], [FRONT, { yaw: 60, pitch: 20 }], [FRONT, { yaw: -45, pitch: 20 }]] as [Camera, Camera][]) {
      for (const hz of [1, 2, 3]) assert.ok(share("stroking", moving([0, 0, 1], hz), cams) > 0.9, `${cams[1].yaw} ${hz} Hz`);
      assert.ok(share("stroking", moving([0, 0, 1]), cams, { hz: 10 }) > 0.9, "slow analysis");
    }
    // what it adds: neither picture alone shows this one
    assert.ok(share("stroking", moving([0, 0, 1]), [FRONT, { yaw: 60, pitch: 20 }], { space: false }) < 0.1);
  });

  it("resting and sideways hands are still no stroke", () => {
    for (const yaw of [45, 60, 90, 120]) {
      const cams: [Camera, Camera] = [FRONT, { yaw, pitch: 20 }];
      assert.equal(share("stroking", moving([0, 0, 0]), cams), 0, `rest ${yaw}`);
      assert.equal(share("stroking", moving([1, 0, 0]), cams), 0, `sideways ${yaw}`);
    }
  });

  it("places hands from the hips by the torso's length, however wide the shoulders are", () => {
    const wide: Person = { ...SITTING, leftShoulder: [0.3, -0.52, 0], rightShoulder: [-0.3, -0.52, 0] };
    const y = [SITTING, wide].map((who) => bodyHandPoints(last(() => who, [FRONT, SIDE]).joined!).right![0]!.y);
    assert.ok(Math.abs(y[0]! - y[1]!) < 0.1, `${y}`);
  });

  it("a hand in front of the face, but not at it, is not at the mouth or nose", () => {
    const LEVEL: Camera = { yaw: 0, pitch: 0 };
    const at = (z: number): Person => ({ ...SITTING, rightWrist: [0, -0.62, z], rightIndex: [0, -0.7, z], rightPinky: [0, -0.69, z], rightThumb: [0, -0.7, z] });
    const near = last(() => at(-0.2), [LEVEL, SIDE]);
    const far = last(() => at(-0.62), [LEVEL, SIDE]);
    assert.ok(handToFace3D(near.joined!)! < 1 && handToFace3D(far.joined!)! > 1);
    assert.equal(share("hand_to_mouth", () => at(-0.2), [LEVEL, SIDE]), 1);
    assert.equal(share("hand_to_mouth", () => at(-0.62), [LEVEL, SIDE]), 0);
    assert.equal(share("hand_to_mouth", () => at(-0.62), [LEVEL, SIDE], { alone: true }), 1, "the front camera alone is fooled");
  });

  it("hands in line but one far in front of the other are not together", () => {
    const hands = (z: number): Person => ({ ...SITTING, leftWrist: [0.03, -0.3, -0.2], rightWrist: [-0.03, -0.3, z] });
    assert.ok(handsApart3D(last(() => hands(-0.2), [FRONT, SIDE]).joined!)! < 1);
    assert.equal(share("hands_together", () => hands(-0.2), [FRONT, SIDE]), 1);
    assert.equal(share("hands_together", () => hands(-0.65), [FRONT, SIDE]), 0);
  });

  it("hands off: a hand held out in front of the body is away from it", () => {
    const held = (z: number): Person => ({ ...SITTING, rightWrist: [-0.05, -0.05, z], leftWrist: [0.45, -0.1, -0.1] });
    assert.ok(share("hands_off", () => held(-0.5), [FRONT, SIDE]) > 0.95);
    assert.equal(share("hands_off", () => held(-0.12), [FRONT, SIDE]), 0);
  });

  it("a pose that has to be seen from the side is judged from a camera that isn't", () => {
    const S = Math.SQRT1_2;
    const turn = (p: P3): P3 => [S * p[0] + S * p[2], p[1], -S * p[0] + S * p[2]];
    // a plank along z, then turned so that neither camera sees it side-on
    const plank: Record<string, P3> = {
      nose: [0, 0.05, -0.75], leftShoulder: [0.18, 0.05, -0.52], rightShoulder: [-0.18, 0.05, -0.52],
      leftElbow: [0.18, 0.3, -0.52], rightElbow: [-0.18, 0.3, -0.52], leftWrist: [0.18, 0.55, -0.52], rightWrist: [-0.18, 0.55, -0.52],
      leftHip: [0.11, 0.17, 0], rightHip: [-0.11, 0.17, 0], leftKnee: [0.11, 0.28, 0.43], rightKnee: [-0.11, 0.28, 0.43],
      leftAnkle: [0.11, 0.38, 0.85], rightAnkle: [-0.11, 0.38, 0.85],
    };
    const who = Object.fromEntries(Object.entries(plank).map(([k, p]) => [k, turn(p)])) as Person;
    const cams: [Camera, Camera] = [{ yaw: 0, pitch: 10 }, { yaw: 90, pitch: 10 }];
    const f = last(() => who, cams);
    assert.deepEqual(assessBody("plank", f.joined!), { state: "in" });
    assert.ok(share("plank", () => who, cams) > 0.9);
    // sitting isn't one
    assert.equal(share("plank", () => SITTING, cams), 0);
  });
});
