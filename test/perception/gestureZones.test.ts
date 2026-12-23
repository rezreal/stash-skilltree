// Slap, kiss and hand on the throat from made-up MediaPipe results of a laptop
// camera (head, shoulders, raised hands), through the mapper with its
// steadying, at the 15 Hz of an action prompt.
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cheekHands, cheekOutline, locateHead, throatOutline } from "../../src/perception/gestureZones.ts";
import { createViewerFrameMapper, type ViewerResults } from "../../src/perception/viewerFrame.ts";
import { createActionCheck, ACTION_HINTS } from "../../src/prompts/actionCheck.ts";
import { promptSpecs } from "../../src/prompts/specs.ts";
import { POSE } from "../../src/prompts/types.ts";
import type { CheckResult, NormPoint, PromptAction, ViewerFrame } from "../../src/prompts/types.ts";
import { createWebcamTester } from "../../src/checks/webcamTest.ts";
import { zoneMarks } from "../../src/checks/zoneMarks.ts";
import { spec } from "../prompts/fixtures.ts";

const ASPECT = 4 / 3;
/** a shoulder width in frame heights */
const SW = 0.5;
type UV = readonly [number, number];

interface Scene {
  /** the wrist, the knuckles' middle and the fingertips' middle, shoulder widths from the nose; undefined: out of the picture */
  hand?: { wrist: UV; knuckles: UV; tips: UV } | undefined;
  /** from the pose model alone, as when the hand model misses it */
  poseOnly?: boolean;
  /** neither model is sure of the hand: the pose only guesses where it is */
  handUnsure?: boolean;
  fist?: boolean;
  /** the other hand does the same on its side */
  both?: boolean;
  hidden?: boolean;
  noShoulders?: boolean;
  /** head tilt, degrees */
  tilt?: number;
  /** centre of the head and scale in the picture */
  nose?: UV;
  sw?: number;
}

function picture(s: Scene): ViewerResults {
  const sw = s.sw ?? SW;
  const [nx, ny] = s.nose ?? [0.5, 0.4];
  const pt = ([u, v]: UV, visibility = 0.95): NormPoint => ({ x: nx + (u * sw) / ASPECT, y: ny + v * sw, visibility });
  const a = ((s.tilt ?? 0) * Math.PI) / 180;
  const face = ([u, v]: UV) => pt([u * Math.cos(a) - v * Math.sin(a), u * Math.sin(a) + v * Math.cos(a)], s.hidden ? 0.05 : 0.95);
  const pose: NormPoint[] = Array.from({ length: 33 }, () => pt([0, 3], 0.05));
  pose[POSE.nose] = face([0, 0]);
  pose[POSE.leftEye] = face([0.08, -0.12]);
  pose[POSE.rightEye] = face([-0.08, -0.12]);
  pose[POSE.leftEar] = face([0.2, -0.05]);
  pose[POSE.rightEar] = face([-0.2, -0.05]);
  pose[POSE.mouthLeft] = face([0.07, 0.1]);
  pose[POSE.mouthRight] = face([-0.07, 0.1]);
  pose[POSE.leftShoulder] = pt([0.5, 0.65], s.noShoulders ? 0.1 : 0.95);
  pose[POSE.rightShoulder] = pt([-0.5, 0.65], s.noShoulders ? 0.1 : 0.95);
  const h = s.hand;
  const hands: NormPoint[][] = [];
  if (h) {
    const seen = s.handUnsure ? 0.05 : 0.95;
    pose[POSE.leftWrist] = pt(h.wrist, seen);
    pose[POSE.leftIndex] = pt(h.knuckles, seen);
    pose[POSE.leftPinky] = pt(h.knuckles, seen);
    if (s.both) {
      const flip = (q: UV): UV => [-q[0], q[1]];
      pose[POSE.rightWrist] = pt(flip(h.wrist), seen);
      pose[POSE.rightIndex] = pt(flip(h.knuckles), seen);
      pose[POSE.rightPinky] = pt(flip(h.knuckles), seen);
      if (!s.poseOnly) hands.push(handPoints(h, !!s.fist).map((p) => pt(flip(p))));
    }
    if (!s.poseOnly && !s.handUnsure) hands.push(handPoints(h, !!s.fist).map((p) => pt(p)));
  }
  return { poses: [pose], hands, faces: [], aspect: ASPECT };
}

/** 21 points of a hand; the fingers side by side across its direction, 0.05 apart */
function handPoints(h: NonNullable<Scene["hand"]>, fist: boolean): UV[] {
  const dx = h.tips[0] - h.knuckles[0];
  const dy = h.tips[1] - h.knuckles[1];
  const d = Math.hypot(dx, dy) || 1;
  const side: UV = [-dy / d, dx / d];
  const out: UV[] = [h.wrist, ...[0.3, 0.5, 0.7, 0.8].map((k): UV => [h.wrist[0] + k * (h.knuckles[0] - h.wrist[0]), h.wrist[1] + k * (h.knuckles[1] - h.wrist[1])])];
  for (const f of [-1.5, -0.5, 0.5, 1.5]) {
    for (const k of fist ? [0, 0.6, 0.2, -0.6] : [0, 0.4, 0.7, 1]) out.push([h.knuckles[0] + k * dx + f * 0.05 * side[0], h.knuckles[1] + k * dy + f * 0.05 * side[1]]);
  }
  return out;
}

const HZ15 = 1000 / 15;
/** frames of a movement, and what the check makes of them */
function frames(ms: number, at: (t: number) => Scene, step = HZ15): ViewerFrame[] {
  const mapper = createViewerFrameMapper();
  const out: ViewerFrame[] = [];
  for (let t = 0; t < ms; t += step) out.push(mapper.map(t, picture(at(t))));
  return out;
}
function judge(action: PromptAction, list: readonly ViewerFrame[], count?: number): CheckResult {
  const c = createActionCheck(spec({ check: "action", action, ...(count ? { count } : {}) }));
  for (const f of list) c.push(f);
  return c.result();
}

const mix = (a: UV, b: UV, k: number): UV => [a[0] + k * (b[0] - a[0]), a[1] + k * (b[1] - a[1])];
const mixHand = (a: NonNullable<Scene["hand"]>, b: NonNullable<Scene["hand"]>, k: number) => ({
  wrist: mix(a.wrist, b.wrist, k),
  knuckles: mix(a.knuckles, b.knuckles, k),
  tips: mix(a.tips, b.tips, k),
});
/** ease in and out, as a hand moves to a place and stops there */
const smooth = (k: number) => {
  const c = Math.min(1, Math.max(0, k));
  return c * c * c * (10 - 15 * c + 6 * c * c);
};

const BESIDE = { wrist: [0.75, 0.45], knuckles: [0.68, 0.2], tips: [0.62, 0.02] } as const;
const ON_CHEEK = { wrist: [0.36, 0.38], knuckles: [0.25, 0.14], tips: [0.2, -0.06] } as const;
const LAP = { wrist: [0.6, 1.5], knuckles: [0.45, 1.6], tips: [0.35, 1.65] } as const;
/** back and forth, at the cheek at half the period */
const slapping = (periodMs: number, more: Partial<Scene> = {}) => (t: number): Scene => ({ ...more, hand: mixHand(BESIDE, ON_CHEEK, (1 - Math.cos((2 * Math.PI * t) / periodMs)) / 2) });

describe("slap_face", () => {
  it("a slap passes, from the hand model or the pose alone, on either cheek", () => {
    assert.equal(judge("slap_face", frames(700, slapping(600))).passed, true);
    assert.equal(judge("slap_face", frames(700, slapping(600, { poseOnly: true }))).passed, true);
    const other = (t: number): Scene => {
      const h = slapping(600)(t).hand!;
      const flip = (p: UV): UV => [-p[0], p[1]];
      return { hand: { wrist: flip(h.wrist), knuckles: flip(h.knuckles), tips: flip(h.tips) } };
    };
    assert.equal(judge("slap_face", frames(700, other)).passed, true);
  });

  it("a light, short pat passes too", () => {
    const near = mixHand(BESIDE, ON_CHEEK, 0.35);
    const pat = (t: number): Scene => ({ hand: mixHand(near, ON_CHEEK, (1 - Math.cos((2 * Math.PI * t) / 500)) / 2) });
    assert.equal(judge("slap_face", frames(600, pat)).passed, true);
  });

  it("counts several; a hand that stays isn't one, and is asked to leave", () => {
    const three = frames(1800, slapping(600));
    assert.equal(judge("slap_face", three, 3).detail, "3 of 3 slaps");
    assert.equal(judge("slap_face", three, 3).passed, true);
    assert.equal(judge("slap_face", three, 4).passed, false);
    const stays = frames(4000, (t) => ({ hand: mixHand(BESIDE, ON_CHEEK, smooth(t / 250)) }));
    assert.equal(judge("slap_face", stays).passed, false);
    assert.equal(judge("slap_face", stays).hint, ACTION_HINTS.offCheek);
  });

  it("the hand may hide the face for a moment, the shoulders may be out of the picture, the head tilted", () => {
    const hides = (t: number): Scene => ({ ...slapping(600)(t), hidden: t > 150 && t < 500 });
    assert.equal(judge("slap_face", frames(1300, hides), 2).passed, true);
    assert.equal(judge("slap_face", frames(700, slapping(600, { noShoulders: true }))).passed, true);
    assert.equal(judge("slap_face", frames(700, slapping(600, { tilt: 15 }))).passed, true);
  });

  it("a head hidden for longer isn't placed any more", () => {
    const list = frames(2000, (t) => ({ hidden: t > 200, noShoulders: t > 200 }));
    assert.ok(list.find((f) => f.t > 600 && f.t < 800)!.head);
    assert.equal(list.at(-1)!.head, undefined);
  });

  it("near misses: typing, scratching the nose, the chin on a hand, a hand moving slowly to the cheek", () => {
    const typing = frames(4000, (t) => ({ hand: { ...LAP, knuckles: [0.45 + 0.05 * Math.sin(t / 60), 1.6] } }));
    assert.equal(judge("slap_face", typing).passed, false);
    const AT_NOSE = { wrist: [0.3, 0.42], knuckles: [0.14, 0.2], tips: [0.02, 0.02] } as const;
    const scratch = (wiggle: number) => (t: number): Scene => {
      const h = mixHand(LAP, AT_NOSE, smooth(t / 600));
      const d = t > 600 ? wiggle * Math.sin(t / 50) : 0;
      return { hand: { wrist: h.wrist, knuckles: [h.knuckles[0] + d, h.knuckles[1]], tips: [h.tips[0] + d, h.tips[1]] } };
    };
    for (const poseOnly of [false, true]) {
      const list = frames(3000, (t) => ({ ...scratch(0.02)(t), poseOnly }));
      assert.equal(judge("slap_face", list).passed, false, `nose, pose only: ${poseOnly}`);
    }
    const FIST = { wrist: [0.05, 0.62], knuckles: [0.02, 0.36], tips: [0.02, 0.24] } as const;
    assert.equal(judge("slap_face", frames(3000, (t) => ({ fist: true, hand: mixHand(LAP, FIST, smooth(t / 600)) }))).passed, false, "chin on a fist");
    const PALM = { wrist: [0.1, 0.45], knuckles: [0.17, 0.2], tips: [0.2, 0] } as const;
    assert.equal(judge("slap_face", frames(4000, (t) => ({ hand: mixHand(LAP, PALM, smooth(t / 600)) }))).passed, false, "chin in the palm");
    const slow = (t: number) => mixHand(BESIDE, ON_CHEEK, smooth(t / 2000) - smooth((t - 2000) / 2000));
    assert.equal(judge("slap_face", frames(4500, (t) => ({ hand: slow(t) }))).passed, false, "slowly there and back");
  });

  it("a hand that drops out of the picture after a slap still counts, one missed for a frame while resting doesn't", () => {
    const drops = frames(1500, (t) => (t < 300 ? slapping(600)(t) : {}));
    assert.equal(judge("slap_face", drops).passed, true);
    const rests = frames(3000, (t) => ({ handUnsure: t > 400 && t < 500, hand: mixHand(BESIDE, ON_CHEEK, smooth(t / 300)) }));
    assert.equal(judge("slap_face", rests).passed, false);
  });

  it("a hand passing by doesn't count, one that drops into the lap after the slap does", () => {
    const from = { wrist: [0.95, 0.35], knuckles: [0.85, 0.05], tips: [0.8, -0.15] } as const;
    const far = { wrist: [-0.5, 1.05], knuckles: [-0.6, 0.8], tips: [-0.65, 0.65] } as const;
    for (const ms of [300, 500, 800]) {
      assert.equal(judge("slap_face", frames(1500, (t) => ({ hand: mixHand(from, far, smooth(t / ms)) }))).passed, false, `past in ${ms} ms`);
    }
    const drop = (t: number): Scene => (t < 300 ? slapping(600)(t) : { hand: mixHand(ON_CHEEK, LAP, smooth((t - 300) / 400)) });
    assert.equal(judge("slap_face", frames(1200, drop)).passed, true);
  });

  it("two hands slapping both cheeks at once are one slap", () => {
    const list = frames(700, (t) => {
      const h = slapping(600)(t).hand!;
      return { hand: h, both: true };
    });
    assert.equal(judge("slap_face", list, 2).detail, "1 of 2 slaps");
  });

  it("scratching the cheek isn't a row of slaps", () => {
    const list = frames(4000, (t) => ({ hand: mixHand(BESIDE, ON_CHEEK, smooth(t / 300) - (t > 300 ? 0.06 * (1 + Math.sin(t / 60)) : 0)) }));
    assert.equal(judge("slap_face", list).passed, false);
  });

  it("nothing to see is unknown, a face without a hand asks for the hand", () => {
    const c = createActionCheck(spec({ check: "action", action: "slap_face" }));
    c.push({ t: 0, facePresent: false, personPresent: false });
    assert.equal(c.live().state, "unknown");
    for (const f of frames(1000, () => ({}))) c.push({ ...f, t: f.t + 100 });
    assert.equal(c.live().hint, ACTION_HINTS.handToCheek);
    assert.equal(c.result().passed, false);
  });
});

describe("hand_on_throat", () => {
  const GRIP = { wrist: [0.28, 0.6], knuckles: [0.08, 0.42], tips: [-0.1, 0.38] } as const;
  const held = (hand: Scene["hand"], more: Partial<Scene> = {}) => judge("hand_on_throat", frames(1500, () => ({ hand, ...more })));

  it("a hand resting there for a moment passes", () => {
    assert.equal(held(GRIP).passed, true);
    assert.equal(held(GRIP, { poseOnly: true }).passed, true);
    assert.equal(held(GRIP, { noShoulders: true }).passed, true);
    assert.equal(held(GRIP, { sw: 0.8, nose: [0.4, 0.3] }).passed, true, "closer to the camera");
    // from the front, the wrist below and the fingers to the side of the neck
    assert.equal(held({ wrist: [0.12, 0.72], knuckles: [0.06, 0.48], tips: [0.06, 0.34] }).passed, true);
    assert.equal(judge("hand_on_throat", frames(500, () => ({ hand: GRIP }))).passed, false, "only passing by");
  });

  it("not at the mouth, the chin, the cheek, the chest or in the lap", () => {
    const places: [string, NonNullable<Scene["hand"]>, Partial<Scene>?][] = [
      ["fingertips at the mouth", { wrist: [0.12, 0.6], knuckles: [0.04, 0.33], tips: [0, 0.12] }],
      ["fingertips at the chin", { wrist: [0.12, 0.68], knuckles: [0.04, 0.4], tips: [0, 0.2] }],
      ["fingertips at the nose", { wrist: [0.3, 0.42], knuckles: [0.14, 0.2], tips: [0.02, 0.02] }],
      ["the chin on a fist", { wrist: [0.05, 0.62], knuckles: [0.02, 0.36], tips: [0.02, 0.24] }, { fist: true }],
      ["the chin in the palm", { wrist: [0.1, 0.45], knuckles: [0.17, 0.2], tips: [0.2, 0] }],
      ["on the chest", { wrist: [0.35, 0.95], knuckles: [0.12, 0.85], tips: [-0.08, 0.8] }],
      ["on the shoulder", { wrist: [0.3, 0.85], knuckles: [0.42, 0.65], tips: [0.5, 0.55] }],
      ["typing", LAP],
    ];
    for (const [what, hand, more] of places) {
      const r = held(hand, more);
      assert.equal(r.passed, false, what);
      assert.equal(r.hint, ACTION_HINTS.handToThroat, what);
    }
  });
});

describe("kiss_screen", () => {
  type Face = { size: number; pucker: number } | undefined;
  function kiss(ms: number, at: (t: number) => Face): CheckResult {
    const c = createActionCheck(spec({ check: "action", action: "kiss_screen" }));
    for (let t = 0; t < ms; t += HZ15) {
      const f = at(t);
      c.push({ t, facePresent: !!f, personPresent: true, ...(f ? { faceSize: f.size, mouthPucker: f.pucker } : {}) });
    }
    return c.result();
  }
  const lean = (t: number, to: number) => 0.2 + (to - 0.2) * smooth((t - 500) / 600);

  it("coming closer with pursed lips passes, also when the face fills or leaves the picture", () => {
    assert.equal(kiss(2000, (t) => ({ size: lean(t, 0.3), pucker: t > 700 ? 0.8 : 0.1 })).passed, true);
    assert.equal(kiss(2000, () => ({ size: 0.4, pucker: 0.7 })).passed, true, "close all along");
    // lost on the way, right after the lips were pursed
    assert.equal(kiss(2000, (t) => (t < 850 ? { size: lean(t, 0.6), pucker: t > 600 ? 0.8 : 0.1 } : undefined)).passed, true);
    // the lips read badly once close
    assert.equal(kiss(2000, (t) => ({ size: lean(t, 0.6), pucker: t > 550 && t < 850 ? 0.8 : 0.1 })).passed, true);
  });

  it("near misses: leaning in without pursed lips, pursed lips from afar, leaving the picture", () => {
    const r = kiss(3000, (t) => ({ size: lean(t, 0.6), pucker: 0.2 }));
    assert.equal(r.passed, false);
    assert.equal(r.hint, ACTION_HINTS.purseLips);
    const far = kiss(3000, () => ({ size: 0.2, pucker: 0.9 }));
    assert.equal(far.passed, false);
    assert.equal(far.hint, ACTION_HINTS.kissCloser);
    assert.equal(kiss(3000, (t) => (t < 850 ? { size: lean(t, 0.6), pucker: 0.1 } : undefined)).passed, false, "leaned out of the picture");
    assert.equal(kiss(3000, (t) => (t < 1000 ? { size: 0.2, pucker: 0.9 } : undefined)).passed, false, "got up");
  });

  it("frames carry the pursed lips and where they are", () => {
    const face: NormPoint[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5 }));
    face[61] = { x: 0.45, y: 0.6 };
    face[291] = { x: 0.55, y: 0.6 };
    const f = createViewerFrameMapper().map(0, { faces: [face], blendshapes: [{ categories: [{ categoryName: "mouthPucker", score: 0.7 }] }] });
    assert.equal(f.mouthPucker, 0.7);
    assert.ok(Math.abs(f.lips!.half - 0.05) < 1e-9 && Math.abs(f.lips!.x - 0.5) < 1e-9);
  });
});

describe("×N slaps in a marker's title", () => {
  const of = (title: string, action = "slap_face", endSeconds?: number) =>
    promptSpecs([{ id: "a", title, seconds: 10, check: "action", action, ...(endSeconds ? { endSeconds } : {}) }])[0]!;
  it("sets the count and leaves time for it; one without", () => {
    assert.deepEqual([of("Slap yourself ×3").count, of("Slap yourself ×3").end], [3, 15]);
    assert.deepEqual([of("Slap yourself x10").count, of("Slap yourself x10").end], [10, 25]);
    assert.equal(of("Slap yourself ×10", "slap_face", 18).end, 18, "the marker's own end stays");
    assert.equal(of("Slap yourself").count, undefined);
    assert.equal(of("Blink ×3", "blink").count, undefined, "other actions as before");
  });
});

describe("zones in the picture", () => {
  it("the outline is the edge the check uses", () => {
    const head = locateHead(picture({ tilt: 10 }).poses![0] as NormPoint[], ASPECT)!;
    for (const side of [0, 1] as const) {
      // a hand whose points all lie on the outline, from the pose model without a wrist
      const p = cheekOutline(head, side)[side === 0 ? 14 : 0]!;
      const pose: NormPoint[] = Array.from({ length: 33 }, () => ({ x: 0, y: 0, visibility: 0 }));
      pose[POSE.leftIndex] = { ...p, visibility: 1 };
      assert.ok(Math.abs(cheekHands(pose, [], head)[0]!.at[side].reach - 1) < 1e-6);
    }
    const ys = throatOutline(head).map((p) => p.y);
    assert.ok(Math.min(...ys) > head.mouth.y && Math.max(...ys) < head.shoulders.y + 0.02);
  });

  it("only the shown checks' zones, lit where it was seen", () => {
    const t = createWebcamTester();
    const list = frames(700, slapping(600));
    let f = list[0]!;
    for (f of list) t.push(f);
    const rows = [t.row("slap_face", f.t), t.row("hand_on_throat", f.t)];
    const lit = zoneMarks(f, rows).map((m) => [m.id, m.lit]);
    assert.deepEqual(lit, [["cheek-left", false], ["cheek-right", true], ["throat", false]]);
    assert.deepEqual(zoneMarks(f, []), []);
    assert.deepEqual(zoneMarks({ ...f, camera: 1 }, [{ ...rows[0]!, camera: 0 }]).map((m) => m.lit), [false, false], "the other camera's picture");
  });
});
