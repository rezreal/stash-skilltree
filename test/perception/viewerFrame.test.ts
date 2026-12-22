import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { POSE } from "../../src/prompts/types.ts";
import type { NormPoint } from "../../src/prompts/types.ts";
import { matrixFromHeadPose } from "../../src/perception/headPose.ts";
import {
  blendshapeScore,
  createViewerFrameMapper,
  handRaised,
  handToMouth,
  handToNose,
  meanDisplacement,
  personPresent,
} from "../../src/perception/viewerFrame.ts";

function body(over: Partial<Record<keyof typeof POSE, NormPoint>> = {}, vis = 0.9): NormPoint[] {
  const pts: NormPoint[] = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.7, visibility: vis }));
  pts[POSE.leftShoulder] = { x: 0.6, y: 0.6, visibility: vis };
  pts[POSE.rightShoulder] = { x: 0.4, y: 0.6, visibility: vis };
  pts[POSE.leftWrist] = { x: 0.65, y: 0.9, visibility: vis };
  pts[POSE.rightWrist] = { x: 0.35, y: 0.9, visibility: vis };
  for (const [k, v] of Object.entries(over)) pts[POSE[k as keyof typeof POSE]] = v!;
  return pts;
}

describe("measures behind the hand checks", () => {
  const head = {
    nose: { x: 0.5, y: 0.38, visibility: 0.9 },
    mouthLeft: { x: 0.48, y: 0.42, visibility: 0.9 },
    mouthRight: { x: 0.52, y: 0.42, visibility: 0.9 },
  };

  it("frames carry the measured value with the verdict: at most 1 is at the mouth or nose", () => {
    const map = (y: number) => createViewerFrameMapper().map(0, { poses: [body({ ...head, leftIndex: { x: 0.5, y, visibility: 0.9 } })], aspect: 4 / 3 });
    let mouth = 0;
    let nose = 0;
    for (let y = 0.2; y < 0.7; y += 0.01) {
      const f = map(y);
      assert.equal(f.handToMouth, f.handToMouthReach! <= 1);
      assert.equal(f.handToNose, f.handToNoseReach! <= 1);
      if (f.handToMouth) mouth++;
      if (f.handToNose) nose++;
    }
    assert.ok(mouth > 5 && nose > 5);
    assert.ok(map(0.6).handToNoseReach! > map(0.5).handToNoseReach!, "farther away reads larger");
  });

  it("the higher wrist's height over its shoulder; missing without a shoulder and wrist in view", () => {
    const f = createViewerFrameMapper().map(0, { poses: [body({ leftWrist: { x: 0.65, y: 0.35, visibility: 0.9 } })] });
    assert.equal(f.handRaised, true);
    assert.ok(Math.abs(f.handRaise! - 0.25) < 1e-9);
    assert.equal(createViewerFrameMapper().map(0, { poses: [body({}, 0.1)] }).handRaise, undefined);
  });
});

describe("handToMouth", () => {
  // shoulders 0.2 apart (x) in a 4:3 frame: shoulder width 0.267; mouth at (0.5, 0.42)
  const head = {
    nose: { x: 0.5, y: 0.38, visibility: 0.9 },
    mouthLeft: { x: 0.48, y: 0.42, visibility: 0.9 },
    mouthRight: { x: 0.52, y: 0.42, visibility: 0.9 },
  };
  const hidden = { x: 0.5, y: 0.42, visibility: 0.1 };

  it("a fingertip at the mouth counts, hands in the lap don't", () => {
    assert.equal(handToMouth(body(head)), false);
    assert.equal(handToMouth(body({ ...head, leftIndex: { x: 0.51, y: 0.44, visibility: 0.9 } })), true);
    assert.equal(handToMouth(body({ ...head, rightIndex: { x: 0.5, y: 0.54, visibility: 0.9 } })), true, "the knuckles of a hand at the lips are below the chin");
    assert.equal(handToMouth(body({ ...head, rightIndex: { x: 0.5, y: 0.6, visibility: 0.9 } })), false, "at the collarbones");
    assert.equal(handToMouth(body({ ...head, rightIndex: { x: 0.5, y: 0.3, visibility: 0.9 } })), false, "at the forehead");
    assert.equal(handToMouth(body({ ...head, rightIndex: { x: 0.6, y: 0.5, visibility: 0.9 } })), false, "beside the jaw");
  });

  it("the reach below the mouth follows a tilted head", () => {
    // the head leans: mouth to the right of and below the nose
    const tilted = { nose: { x: 0.47, y: 0.38, visibility: 0.9 }, mouthLeft: { x: 0.49, y: 0.4, visibility: 0.9 }, mouthRight: { x: 0.51, y: 0.42, visibility: 0.9 } };
    const at = (x: number, y: number) => handToMouth(body({ ...tilted, leftIndex: { x, y, visibility: 0.9 } }));
    assert.equal(at(0.58, 0.47), true, "down the face");
    assert.equal(at(0.42, 0.47), false, "the other way");
  });

  it("a wrist reaches further (palm or cupped hand at the lips)", () => {
    const noFingers = { leftPinky: hidden, rightPinky: hidden, leftIndex: hidden, rightIndex: hidden, leftThumb: hidden, rightThumb: hidden };
    assert.equal(handToMouth(body({ ...head, ...noFingers, leftWrist: { x: 0.5, y: 0.52, visibility: 0.9 } })), true);
    assert.equal(handToMouth(body({ ...head, ...noFingers, leftWrist: { x: 0.5, y: 0.6, visibility: 0.9 } })), false);
  });

  it("falls back to the nose when the hand hides the mouth corners", () => {
    const covered = { ...head, mouthLeft: hidden, mouthRight: hidden };
    assert.equal(handToMouth(body({ ...covered, leftIndex: { x: 0.5, y: 0.4, visibility: 0.9 } })), true);
  });

  it("measures in the frame's aspect: shoulder width is horizontal, so a vertical offset counts less in a wide frame", () => {
    const below = body({ ...head, leftIndex: { x: 0.5, y: 0.54, visibility: 0.9 } });
    assert.equal(handToMouth(below, 4 / 3), true);
    assert.equal(handToMouth(below, 1), false);
  });

  it("can't tell without shoulders, a mouth or any hand point", () => {
    assert.equal(handToMouth(undefined), undefined);
    assert.equal(handToMouth(body({ ...head, leftShoulder: { x: 0.6, y: 0.6, visibility: 0.2 } })), undefined);
    assert.equal(handToMouth(body({ ...head, mouthLeft: hidden, mouthRight: hidden, nose: hidden })), undefined);
    const noHands = Object.fromEntries(
      (["leftWrist", "rightWrist", "leftPinky", "rightPinky", "leftIndex", "rightIndex", "leftThumb", "rightThumb"] as const).map((k) => [k, hidden]),
    );
    assert.equal(handToMouth(body({ ...head, ...noHands })), undefined);
  });
});

describe("handToNose", () => {
  // an adult face in a 4:3 frame, y in shoulder widths (sw 0.2 * 4/3) from the nose tip
  const sw = (0.2 * 4) / 3;
  const pt = (u: number, v: number, visibility = 0.9): NormPoint => ({ x: 0.5 + (u * sw * 3) / 4, y: 0.38 + v * sw, visibility });
  const face = {
    nose: pt(0, 0),
    leftEye: pt(0.08, -0.12),
    rightEye: pt(-0.08, -0.12),
    mouthLeft: pt(0.07, 0.1),
    mouthRight: pt(-0.07, 0.1),
  };
  const at = (u: number, v: number, over = {}) => handToNose(body({ ...face, leftIndex: pt(u, v), ...over }));

  it("passes at, beside and just below the nose, down to the mouth", () => {
    assert.equal(at(0, 0), true);
    assert.equal(at(0.12, 0), true, "beside the nose");
    assert.equal(at(-0.12, 0.05), true);
    assert.equal(at(0, 0.1), true, "at the mouth: too close to tell apart");
    assert.equal(at(0.03, 0.16), true, "fingers around a small bottle under the nose");
    assert.equal(handToNose(body({ ...face, rightThumb: pt(0, 0.05) })), true, "any finger of either hand");
  });

  it("not at the chin, cheek, forehead or on the head, nor in the lap", () => {
    for (const [u, v, what] of [
      [0, 0.21, "chin"],
      [0, 0.3, "under the chin"],
      [0.2, 0, "cheek"],
      [-0.19, 0.08, "lower cheek"],
      [0.14, 0.17, "jaw"],
      [0, -0.2, "forehead"],
      [0, -0.45, "top of the head"],
    ] as const) assert.equal(at(u, v), false, what);
    assert.equal(handToNose(body(face)), false);
  });

  it("the wrist alone doesn't count", () => {
    assert.equal(handToNose(body({ ...face, leftWrist: pt(0, 0.1) })), false);
  });

  it("reaches with the fingertip, not the knuckle the pose model marks", () => {
    // fingertip under the nose: the knuckle a finger's length lower, the wrist below it
    const point = (knuckle: number) => ({ leftWrist: pt(0, knuckle + 0.25), leftIndex: pt(0, knuckle) });
    const seen = (k: number) => handToNose(body({ ...face, ...point(k) }));
    assert.equal(seen(0.25), true, "tip at the mouth's height or above");
    assert.equal(seen(0.3), true);
    assert.equal(seen(0.4), false, "tip below the chin");
  });

  it("uses the hand model's fingertips for the hand it found", () => {
    const pose = body({ ...face, leftWrist: pt(0, 0.45), leftIndex: pt(0, 0.2) });
    const hand = (tip: number) => Array.from({ length: 21 }, (_, i) => (i === 0 ? pt(0, 0.45) : [4, 8, 12, 16, 20].includes(i) ? pt(0, tip) : pt(0, 0.25)));
    assert.equal(handToNose(pose, 4 / 3, [hand(0.05)]), true, "just below the nose");
    assert.equal(handToNose(pose, 4 / 3, [hand(-0.13)]), false, "between the eyes");
    assert.equal(handToNose(pose, 4 / 3, [hand(0.24)]), false, "a fist under the chin");
    // only the other hand found, in the lap: this one is still judged by the pose
    const lap = hand(0).map(() => pt(0.5, 1.9));
    assert.equal(handToNose(pose, 4 / 3, [lap]), true);
  });

  it("follows a tilted head", () => {
    // head tipped 90 degrees: the mouth is beside the nose in the image
    const tipped = { mouthLeft: pt(0.1, 0.07), mouthRight: pt(0.1, -0.07) };
    assert.equal(at(0.17, 0, tipped), true, "just past the mouth");
    assert.equal(at(0.22, 0, tipped), false, "the chin");
    assert.equal(at(0, 0.2, tipped), false, "the cheek");
  });

  it("the hand may hide the mouth or the nose", () => {
    const noMouth = { mouthLeft: pt(0, 0.1, 0.1), mouthRight: pt(0, 0.1, 0.1) };
    const noNose = { ...noMouth, nose: pt(0, 0, 0.1) };
    for (const over of [noMouth, noNose]) {
      assert.equal(at(0, 0.05, over), true);
      assert.equal(at(0, 0.21, over), false);
    }
    assert.equal(at(0, 0, { ...noNose, leftEye: pt(0, 0, 0.1) }), undefined);
  });

  it("can't tell without shoulders or finger points", () => {
    assert.equal(handToNose(undefined), undefined);
    assert.equal(at(0, 0, { leftShoulder: { x: 0.6, y: 0.6, visibility: 0.2 } }), undefined);
    const hidden = pt(0, 0, 0.1);
    const none = { leftPinky: hidden, rightPinky: hidden, leftIndex: hidden, rightIndex: hidden, leftThumb: hidden, rightThumb: hidden };
    assert.equal(handToNose(body({ ...face, ...none })), undefined);
  });
});

describe("handRaised", () => {
  it("needs a wrist more than 0.1 above its own shoulder", () => {
    assert.equal(handRaised(body()), false);
    assert.equal(handRaised(body({ leftWrist: { x: 0.65, y: 0.45, visibility: 0.9 } })), true);
    assert.equal(handRaised(body({ rightWrist: { x: 0.35, y: 0.45, visibility: 0.9 } })), true);
    assert.equal(handRaised(body({ leftWrist: { x: 0.65, y: 0.55, visibility: 0.9 } })), false, "only 0.05 above");
  });
  it("ignores invisible joints", () => {
    assert.equal(handRaised(body({ leftWrist: { x: 0.65, y: 0.3, visibility: 0.1 } })), false);
    assert.equal(
      handRaised(body({ leftWrist: { x: 0.65, y: 0.3, visibility: 0.9 }, leftShoulder: { x: 0.6, y: 0.6, visibility: 0.2 } })),
      false,
    );
    assert.equal(handRaised(undefined), false);
  });
  it("accepts a low-visibility wrist at the frame edge", () => {
    assert.equal(handRaised(body({ leftWrist: { x: 0.65, y: 0.02, visibility: 0.35 } })), true);
  });
});

describe("meanDisplacement", () => {
  it("averages over points visible in both frames", () => {
    const a = [{ x: 0, y: 0, visibility: 1 }, { x: 0, y: 0, visibility: 1 }, { x: 0, y: 0, visibility: 0.1 }];
    const b = [{ x: 0.3, y: 0.4, visibility: 1 }, { x: 0, y: 0.1, visibility: 1 }, { x: 1, y: 1, visibility: 1 }];
    assert.ok(Math.abs(meanDisplacement(a, b)! - 0.3) < 1e-9);
    assert.equal(meanDisplacement(undefined, b), undefined);
    assert.equal(meanDisplacement([{ x: 0, y: 0, visibility: 0 }], [{ x: 0, y: 0, visibility: 0 }]), undefined);
    assert.equal(meanDisplacement([{ x: 0, y: 0 }], [{ x: 0, y: 0.5 }]), 0.5, "no visibility = visible");
  });
});

describe("personPresent", () => {
  it("is a face, or >= 8 visible pose landmarks", () => {
    assert.equal(personPresent(true, undefined), true);
    assert.equal(personPresent(false, undefined), false);
    assert.equal(personPresent(false, body()), true);
    const few = body({}, 0.2);
    for (let i = 0; i < 7; i++) few[i] = { ...few[i], visibility: 0.9 };
    assert.equal(personPresent(false, few), false);
    few[7] = { ...few[7], visibility: 0.9 };
    assert.equal(personPresent(false, few), true);
  });
});

describe("createViewerFrameMapper", () => {
  const face = Array.from({ length: 478 }, (_, i) => ({ x: 0.5 + 0.001 * i, y: 0.4, z: 0, visibility: 0 }));
  const shapes = [
    {
      categories: [
        { categoryName: "eyeBlinkLeft", score: 0.8 },
        { categoryName: "eyeBlinkRight", score: 0.7 },
        { categoryName: "jawOpen", score: 0.6 },
      ],
    },
  ];

  it("maps face, blendshapes, head pose, pose and aspect", () => {
    const m = createViewerFrameMapper();
    const f = m.map(1000, {
      faces: [face],
      blendshapes: shapes,
      matrices: [{ data: matrixFromHeadPose({ yaw: 20, pitch: -10, roll: 5 }) }],
      poses: [body({ leftWrist: { x: 0.65, y: 0.3, visibility: 0.9 } }).map((p) => ({ ...p, z: 0, visibility: p.visibility ?? 0 }))],
      aspect: 4 / 3,
    });
    assert.equal(f.t, 1000);
    assert.equal(f.facePresent, true);
    assert.equal(f.personPresent, true);
    assert.equal(f.eyeBlinkLeft, 0.8);
    assert.equal(f.eyeBlinkRight, 0.7);
    assert.ok(Math.abs(f.yaw! - 20) < 1e-6 && Math.abs(f.pitch! + 10) < 1e-6 && Math.abs(f.roll! - 5) < 1e-6);
    assert.equal(f.handRaised, true);
    assert.equal(f.jawOpen, 0.6);
    assert.equal(typeof f.handToMouth, "boolean");
    assert.equal(typeof f.handToNose, "boolean");
    assert.equal(f.pose!.length, 33);
    assert.equal(f.aspect, 4 / 3);
    assert.equal(f.motion, undefined, "no previous frame");
  });

  it("measures motion against the previous frame of the same kind", () => {
    const m = createViewerFrameMapper();
    const p0 = body();
    const p1 = p0.map((p) => ({ ...p, x: p.x + 0.02 }));
    m.map(0, { poses: [p0] });
    const f = m.map(100, { poses: [p1] });
    assert.ok(f.motion! > 0.005 && f.motion! < 0.02, `steadied points, ${f.motion}`);
    // switch to face only: no motion this frame, then face motion
    assert.equal(m.map(200, { faces: [face] }).motion, undefined);
    const moved = face.map((p) => ({ ...p, y: p.y + 0.01 }));
    assert.ok(Math.abs(m.map(300, { faces: [moved] }).motion! - 0.01) < 1e-9);
    m.reset();
    assert.equal(m.map(400, { faces: [moved] }).motion, undefined);
  });

  it("a model that didn't look doesn't make the person leave", () => {
    const m = createViewerFrameMapper();
    assert.equal(m.map(0, { faces: [], poses: [body()] }).personPresent, true);
    assert.equal(m.map(60, { faces: [] }).personPresent, true, "the body wasn't looked for");
    assert.equal(m.map(900, { faces: [], poses: [] }).personPresent, false);
    assert.equal(m.map(960, { poses: [] }).personPresent, false);
    assert.equal(m.map(1000, { poses: [body()] }).personPresent, true);
  });

  it("reports nobody when nothing was found", () => {
    const f = createViewerFrameMapper().map(5, { faces: [], poses: [] });
    assert.deepEqual(f, { t: 5, facePresent: false, personPresent: false, handRaised: false });
  });

  it("blendshapeScore finds by name", () => {
    assert.equal(blendshapeScore(shapes[0], "eyeBlinkRight"), 0.7);
    assert.equal(blendshapeScore(shapes[0], "mouthSmileLeft"), undefined);
    assert.equal(blendshapeScore(undefined, "jawOpen"), undefined);
  });
});
