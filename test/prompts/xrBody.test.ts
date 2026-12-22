import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createActionCheck } from "../../src/prompts/actionCheck.ts";
import type { PromptAction } from "../../src/prompts/types.ts";
import {
  assessXRPose,
  bodyForward,
  createXRFrameBuilder,
  headAngles,
  headPoint,
  XR_BODY,
  xrCanJudge,
  xrHandRaised,
  xrHandToMouth,
  xrHandToNose,
} from "../../src/prompts/xrBody.ts";
import { spec } from "./fixtures.ts";
import { EYES, hand, headAt, LAP_R, snap } from "./xrFixtures.ts";

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

describe("headAngles / bodyForward", () => {
  it("reads pitch and yaw in degrees, left and up positive", () => {
    const a = headAngles(headAt(20, 30).orientation);
    close(a.pitch, 20);
    close(a.yaw, 30);
    close(a.roll, 0);
  });
  it("keeps the body forward while looking straight down or up", () => {
    for (const pitch of [-90, -60, 0, 45, 89]) {
      const f = bodyForward(headAt(pitch).orientation)!;
      close(f.x, 0);
      close(f.z, -1);
    }
    const turned = bodyForward(headAt(-90, 90).orientation)!;
    close(turned.x, -1);
  });
});

describe("hand booleans", () => {
  it("hand_raised: a wrist above eye height", () => {
    assert.equal(xrHandRaised(snap(0)), false);
    assert.equal(xrHandRaised(snap(0, { right: hand({ x: 0.2, y: 1.4, z: -0.1 }, { x: 0, y: 1, z: 0 }) })), true);
    assert.equal(xrHandRaised(snap(0, { left: undefined, right: undefined })), undefined);
    assert.equal(xrHandRaised(snap(0, { head: undefined })), undefined);
  });
  it("hand_to_mouth: a fingertip at the mouth", () => {
    const mouth = headPoint(headAt(), XR_BODY.mouthLocal);
    // fingers pointing back at the face, index tip 2 cm in front of the mouth
    const wrist = { x: mouth.x, y: mouth.y, z: mouth.z - 0.19 };
    assert.equal(xrHandToMouth(snap(0, { right: hand(wrist, { x: 0, y: 0, z: 1 }) })), true);
    assert.equal(xrHandToMouth(snap(0)), false);
    assert.equal(xrHandToMouth(snap(0, { left: undefined, right: undefined })), undefined);
  });
});

describe("xrHandToNose", () => {
  const tipAt = (x: number, y: number, z: number, head = headAt()) => xrHandToNose(snap(0, { head, right: { indexTip: headPoint(head, { x, y, z }) } }));
  it("a fingertip at the nose, down to the lips", () => {
    assert.equal(tipAt(0, -0.045, -0.03), true);
    assert.equal(tipAt(0.03, -0.045, -0.02), true, "beside the nose");
    assert.equal(tipAt(0, -0.08, -0.03), true, "just below it");
    assert.equal(tipAt(0, -0.08, -0.03, headAt(-30, 40)), true, "with the head turned");
  });
  it("not at the chin, cheek, forehead or on the head", () => {
    assert.equal(tipAt(0, -0.115, -0.01), false, "chin");
    assert.equal(tipAt(0.065, -0.05, 0), false, "cheek");
    assert.equal(tipAt(0, 0.05, 0), false, "forehead");
    assert.equal(tipAt(0, 0.13, 0.08), false, "top of the head");
    assert.equal(xrHandToNose(snap(0)), false);
  });
  it("can't tell without head or fingertips", () => {
    assert.equal(xrHandToNose(snap(0, { head: undefined })), undefined);
    assert.equal(xrHandToNose(snap(0, { left: undefined, right: { palm: EYES } })), undefined);
  });
});

describe("assessXRPose", () => {
  const up = { x: 0, y: 1, z: 0 };
  it("arms_up needs both wrists well above the head", () => {
    const high = snap(0, { left: hand({ x: -0.2, y: 1.6, z: 0 }, up), right: hand({ x: 0.2, y: 1.6, z: 0 }, up) });
    assert.equal(assessXRPose("arms_up", high).state, "in");
    const one = snap(0, { right: hand({ x: 0.2, y: 1.6, z: 0 }, up) });
    assert.deepEqual(assessXRPose("arms_up", one), { state: "out", hint: "Raise both hands above your head" });
    assert.equal(assessXRPose("arms_up", snap(0, { left: undefined })).state, "unknown");
  });
  it("hands_on_head: both palms at the head, not at the chin", () => {
    const c = headPoint(headAt(), XR_BODY.headCentreLocal);
    const on = snap(0, {
      left: { wrist: { x: c.x - 0.15, y: c.y + 0.05, z: c.z }, palm: { x: c.x - 0.08, y: c.y + 0.1, z: c.z } },
      right: { wrist: { x: c.x + 0.15, y: c.y + 0.05, z: c.z }, palm: { x: c.x + 0.08, y: c.y + 0.1, z: c.z } },
    });
    assert.equal(assessXRPose("hands_on_head", on).state, "in");
    const chin = snap(0, {
      left: { palm: { x: -0.06, y: EYES.y - 0.12, z: -0.05 } },
      right: { palm: { x: 0.06, y: EYES.y - 0.12, z: -0.05 } },
    });
    assert.equal(assessXRPose("hands_on_head", chin).state, "out");
    assert.equal(assessXRPose("hands_on_head", snap(0)).state, "out");
  });
  it("hands_together: palms touching in front of the chest", () => {
    const pray = snap(0, { left: { palm: { x: -0.02, y: 0.9, z: -0.3 } }, right: { palm: { x: 0.02, y: 0.9, z: -0.3 } } });
    assert.equal(assessXRPose("hands_together", pray).state, "in");
    assert.equal(assessXRPose("hands_together", snap(0)).state, "out");
    const overhead = snap(0, { left: { palm: { x: -0.02, y: 1.6, z: 0 } }, right: { palm: { x: 0.02, y: 1.6, z: 0 } } });
    assert.deepEqual(assessXRPose("hands_together", overhead), { state: "out", hint: "Hold your hands in front of your chest" });
  });
});

describe("xrCanJudge", () => {
  it("covers hands and head, not eyes, mouth, legs", () => {
    for (const a of ["nod", "shake_head", "stroking", "hands_off", "hand_raised", "hand_to_mouth", "sniff", "arms_up", "hands_on_head", "hands_together"] as const) {
      assert.ok(xrCanJudge(a), a);
    }
    for (const a of ["eyes_closed", "mouth_open", "still", "kneel", "stand", "lie_down", "cobra"] as const) assert.ok(!xrCanJudge(a), a);
  });
});

describe("createXRFrameBuilder", () => {
  it("frames carry head angles, hands body-relative, the pose verdicts", () => {
    const b = createXRFrameBuilder();
    const f = b.push(snap(0));
    assert.equal(f.facePresent, true);
    assert.equal(f.personPresent, true);
    close(f.pitch!, 0);
    assert.equal(f.handRaised, false);
    assert.equal(f.handToMouth, false);
    assert.ok(f.xr);
    // hips under the neck: eyes 1.2 - 0.18 - 0.5 = 0.52; the lap wrist (0.6) is 0.08 m above them
    close(f.xr.hands.right!.y, -0.08 / XR_BODY.shoulderWidthM);
    close(f.xr.hands.right!.x, 0.15 / XR_BODY.shoulderWidthM);
    close(f.xr.hands.left!.x, -0.15 / XR_BODY.shoulderWidthM);
    assert.equal(f.xr.poses.arms_up?.state, "out");
  });
  it("without a head: no face, no person", () => {
    const f = createXRFrameBuilder().push(snap(0, { head: undefined }));
    assert.equal(f.facePresent, false);
    assert.equal(f.xr?.hint, "The headset lost track of your head");
  });
  it("unwraps yaw across ±180", () => {
    const b = createXRFrameBuilder();
    const yaws = [170, 178, -178, -170].map((y, i) => b.push(snap(i * 30, { head: headAt(0, y) })).yaw!);
    close(yaws[0]!, 170);
    close(yaws[2]!, 182);
    close(yaws[3]!, 190);
  });
  it("smooths the hip estimate, so a nod doesn't move the hands", () => {
    const b = createXRFrameBuilder();
    const y0 = b.push(snap(0)).xr!.hands.right!.y;
    const y1 = b.push(snap(33, { head: headAt(-30) })).xr!.hands.right!.y;
    assert.ok(Math.abs(y1 - y0) < 0.01, `${y0} -> ${y1}`);
  });
});

// --- the action checks on XR frames ----------------------------------------------------

function run(action: PromptAction, frames: (t: number) => Parameters<ReturnType<typeof createXRFrameBuilder>["push"]>[0], ms: number, end = 15) {
  const c = createActionCheck(spec({ check: "action", action, start: 0, end, holdSec: 2 }));
  const b = createXRFrameBuilder();
  for (let t = 0; t <= ms; t += 33) c.push(b.push(frames(t)));
  return c.result();
}

const strokeAt = (t: number, hz = 1.5) => {
  const dy = 0.05 * Math.sin((2 * Math.PI * hz * t) / 1000);
  return snap(t, { right: hand({ ...LAP_R, y: LAP_R.y + dy }) });
};

describe("action checks from XR frames", () => {
  it("stroking: the right wrist swinging at the lap", () => {
    assert.equal(run("stroking", (t) => strokeAt(t), 4000).passed, true);
    assert.equal(run("stroking", (t) => snap(t), 4000).passed, false);
  });
  it("hands_off: hands held away pass, resting at the lap or stroking doesn't", () => {
    const away = (t: number) => snap(t, { left: hand({ x: -0.5, y: 0.8, z: -0.3 }), right: hand({ x: 0.5, y: 0.8, z: -0.3 }) });
    assert.equal(run("hands_off", away, 4000).passed, true);
    assert.equal(run("hands_off", (t) => snap(t), 4000).passed, false);
    assert.equal(run("hands_off", (t) => strokeAt(t), 4000).passed, false);
  });
  it("stroking without tracked hands is unknown, with the headset hint", () => {
    const r = run("stroking", (t) => snap(t, { left: undefined, right: undefined }), 3000);
    assert.equal(r.passed, false);
    assert.equal(r.progress, 0);
    assert.equal(r.hint, "Keep your hands where the headset can see them");
  });
  it("stroking uses the XR calibration, not the camera's", () => {
    const cal = { v: 1 as const, hand: "right" as const, cx: 0, cy: -1.5, amplitude: 0.2, rateHz: 1.5, savedAt: "" };
    const c = createActionCheck(spec({ check: "action", action: "stroking", start: 0, end: 15 }), { xrStroke: cal });
    const b = createXRFrameBuilder();
    // the strokes aren't where the calibration has them
    for (let t = 0; t <= 4000; t += 33) c.push(b.push(strokeAt(t)));
    assert.equal(c.result().passed, false);
  });
  it("nod and shake_head from head pitch and yaw", () => {
    const osc = (t: number) => 15 * Math.sin((2 * Math.PI * t) / 1000);
    assert.equal(run("nod", (t) => snap(t, { head: headAt(osc(t)) }), 2500).passed, true);
    assert.equal(run("nod", (t) => snap(t, { head: headAt(0, osc(t)) }), 2500).passed, false);
    assert.equal(run("shake_head", (t) => snap(t, { head: headAt(0, osc(t)) }), 2500).passed, true);
  });
  it("sniff: a hand held at the nose; one hold is enough in a long window", () => {
    const nose = headPoint(headAt(), XR_BODY.noseLocal);
    const up = (t: number) => snap(t, { right: hand({ x: nose.x, y: nose.y, z: nose.z - 0.19 }, { x: 0, y: 0, z: 1 }) });
    assert.equal(run("sniff", up, 500).passed, false);
    assert.equal(run("sniff", (t) => (t < 1000 ? up(t) : snap(t)), 20_000, 60).passed, true);
    const low = run("sniff", (t) => snap(t), 3000);
    assert.equal(low.passed, false);
    assert.equal(low.hint, "Bring a hand to your nose");
    assert.equal(run("sniff", (t) => snap(t, { left: undefined, right: undefined }), 3000).hint, "Keep your hands where the headset can see them");
  });
  it("arms_up, hand_raised, hands_together hold", () => {
    const up = { x: 0, y: 1, z: 0 };
    const high = (t: number) => snap(t, { left: hand({ x: -0.2, y: 1.6, z: 0 }, up), right: hand({ x: 0.2, y: 1.6, z: 0 }, up) });
    assert.equal(run("arms_up", high, 2000).passed, true);
    assert.equal(run("hand_raised", high, 1000).passed, true);
    assert.equal(run("arms_up", (t) => snap(t), 2000).passed, false);
    const pray = (t: number) => snap(t, { left: { palm: { x: -0.02, y: 0.9, z: -0.3 } }, right: { palm: { x: 0.02, y: 0.9, z: -0.3 } } });
    assert.equal(run("hands_together", pray, 2000).passed, true);
  });
  it("body poses XR can't judge stay unknown with a VR hint", () => {
    const r = run("kneel", (t) => snap(t), 3000);
    assert.equal(r.passed, false);
    assert.equal(r.progress, 0);
    assert.equal(r.hint, "Can't be checked with VR hand tracking");
  });
});

