// Checks added from the marker-extraction findings: face actions, poses and
// gestures, speech prompts (say, answer, repeat ×N, {performer}).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ACTION_HINTS, createActionCheck, curledFingers } from "../../src/prompts/actionCheck.ts";
import type { ActionCheck } from "../../src/prompts/actionCheck.ts";
import { assessPosture, POSTURE_HINTS as H } from "../../src/prompts/posture.ts";
import { parseRepeatTitle, promptSpecs } from "../../src/prompts/specs.ts";
import { countPhrase, createSpeechCheck, grammarFor, parseKeywords, yesNo } from "../../src/prompts/speechCheck.ts";
import { isSpeechCheck, scheduleChecks, selectSpecs } from "../../src/checks/schedule.ts";
import { faceSize } from "../../src/perception/viewerFrame.ts";
import type { MarkerInput } from "../../src/core/types.ts";
import type { NormPoint, PromptAction, PromptSpec, ViewerFrame } from "../../src/prompts/types.ts";
import { pose, spec } from "./fixtures.ts";

const STEP = 33;
function check(action: PromptAction, over: Partial<PromptSpec> = {}): ActionCheck {
  return createActionCheck(spec({ check: "action", action, holdSec: 2, ...over }));
}
function feed(c: ActionCheck, from: number, to: number, f: (t: number) => Partial<ViewerFrame>): void {
  for (let t = from; t < to; t += STEP) c.push({ t, facePresent: true, personPresent: true, ...f(t) });
}

// webcam frames, aspect 4/3; y grows downwards
const DESK = { nose: [0.5, 0.3], leftEye: [0.48, 0.28], rightEye: [0.52, 0.28], leftShoulder: [0.4, 0.5], rightShoulder: [0.6, 0.5] } as const;
const STANDING = {
  nose: [0.5, 0.15],
  leftShoulder: [0.45, 0.25],
  rightShoulder: [0.55, 0.25],
  leftHip: [0.47, 0.5],
  rightHip: [0.53, 0.5],
  leftKnee: [0.47, 0.7],
  rightKnee: [0.53, 0.7],
  leftAnkle: [0.47, 0.9],
  rightAnkle: [0.53, 0.9],
} as const;
const TABLE = {
  leftShoulder: [0.6, 0.5],
  leftElbow: [0.6, 0.63],
  leftWrist: [0.6, 0.77],
  leftHip: [0.35, 0.5],
  leftKnee: [0.35, 0.75],
  leftAnkle: [0.15, 0.77],
  nose: [0.7, 0.53],
} as const;

describe("new poses", () => {
  it("sit: thighs level, back upright", () => {
    const chair = { leftShoulder: [0.5, 0.3], leftHip: [0.5, 0.55], leftKnee: [0.68, 0.56], leftAnkle: [0.68, 0.8] } as const;
    assert.deepEqual(assessPosture("sit", pose(chair)), { state: "in" });
    assert.deepEqual(assessPosture("sit", pose(STANDING)), { state: "out", hint: H.sitDown });
    // slumped forward
    assert.deepEqual(assessPosture("sit", pose({ ...chair, leftShoulder: [0.75, 0.45] })), { state: "out", hint: H.sitUp });
    // a desk webcam can't see the hips
    assert.equal(assessPosture("sit", pose(DESK)).state, "unknown");
  });

  it("all_fours: hands and knees, any head", () => {
    assert.deepEqual(assessPosture("all_fours", pose(TABLE)), { state: "in" });
    assert.deepEqual(assessPosture("all_fours", pose({ ...TABLE, nose: undefined })), { state: "in" });
    assert.equal(assessPosture("all_fours", pose({ ...STANDING, leftElbow: [0.44, 0.38], leftWrist: [0.44, 0.5] })).state, "out");
  });

  it("bow: head down to the shoulders, or the torso leaning seen side-on", () => {
    assert.deepEqual(assessPosture("bow", pose(DESK)), { state: "out", hint: H.bowForward });
    assert.deepEqual(assessPosture("bow", pose({ ...DESK, nose: [0.5, 0.52], leftEye: undefined, rightEye: undefined })), { state: "in" });
    const side = { leftShoulder: [0.65, 0.45], rightShoulder: [0.66, 0.45], leftHip: [0.5, 0.6], nose: [0.75, 0.5] } as const;
    assert.deepEqual(assessPosture("bow", pose(side)), { state: "in" });
    const upright = { leftShoulder: [0.5, 0.3], rightShoulder: [0.51, 0.3], leftHip: [0.5, 0.6], nose: [0.55, 0.22] } as const;
    assert.deepEqual(assessPosture("bow", pose(upright)), { state: "out", hint: H.bowForward });
  });

  it("salute: a hand at the brow with the elbow out", () => {
    const hand = { rightIndex: [0.53, 0.27], rightWrist: [0.6, 0.3] } as const;
    assert.deepEqual(assessPosture("salute", pose({ ...DESK, ...hand, rightElbow: [0.72, 0.45] })), { state: "in" });
    assert.deepEqual(assessPosture("salute", pose({ ...DESK, ...hand, rightElbow: [0.58, 0.7] })), { state: "out", hint: H.elbowOut });
    assert.deepEqual(assessPosture("salute", pose({ ...DESK, rightWrist: [0.6, 0.8], rightElbow: [0.62, 0.65] })), { state: "out", hint: H.salute });
  });

  it("palms: both hands up, fingers up", () => {
    const up = { leftWrist: [0.38, 0.45], rightWrist: [0.62, 0.45] } as const;
    assert.deepEqual(assessPosture("palms", pose({ ...DESK, ...up, leftIndex: [0.38, 0.38], rightIndex: [0.62, 0.38] })), { state: "in" });
    assert.deepEqual(assessPosture("palms", pose({ ...DESK, ...up, leftIndex: [0.38, 0.5] })), { state: "out", hint: H.fingersUp });
    assert.deepEqual(assessPosture("palms", pose({ ...DESK, leftWrist: [0.38, 0.95], rightWrist: [0.62, 0.95] })), { state: "out", hint: H.palmsUp });
  });
});

describe("face actions", () => {
  const open = { eyeBlinkLeft: 0.05, eyeBlinkRight: 0.05 };
  const shut = { eyeBlinkLeft: 0.8, eyeBlinkRight: 0.8 };

  it("blink: open, closed", () => {
    const c = check("blink");
    feed(c, 0, 300, () => open);
    assert.equal(c.result().passed, false);
    feed(c, 300, 400, () => shut);
    assert.equal(c.result().passed, true);
    // eyes closed from the start is no blink
    const d = check("blink");
    feed(d, 0, 2000, () => shut);
    assert.equal(d.result().passed, false);
  });

  it("blink ×N counts blinks", () => {
    const c = check("blink", { count: 2 });
    feed(c, 0, 1000, (t) => (t % 500 < 400 ? open : shut));
    assert.equal(c.result().passed, true);
    const d = check("blink", { count: 3 });
    feed(d, 0, 1000, (t) => (t % 500 < 400 ? open : shut));
    assert.equal(d.result().passed, false);
  });

  it("no_blink: eyes open the whole window; one blink fails it", () => {
    const c = check("no_blink", { start: 0, end: 3 });
    feed(c, 0, 3000, () => open);
    assert.equal(c.result().passed, true);
    const d = check("no_blink", { start: 0, end: 3 });
    feed(d, 0, 3000, (t) => (t > 1500 && t < 1600 ? shut : open));
    assert.equal(d.result().passed, false);
    // too little face time: no evidence
    const e = check("no_blink", { start: 0, end: 3 });
    feed(e, 0, 1000, () => open);
    assert.equal(e.result().passed, false);
  });

  it("smile, head_down", () => {
    const s = check("smile");
    feed(s, 0, 1500, () => ({ mouthSmile: 0.3 })); // a light smile is enough
    assert.equal(s.result().passed, true);
    const n = check("smile");
    feed(n, 0, 3000, () => ({ mouthSmile: 0.1 }));
    assert.equal(n.result().passed, false);
    const h = check("head_down");
    feed(h, 0, 2000, () => ({ pitch: -25 }));
    assert.equal(h.result().passed, true);
    const u = check("head_down");
    feed(u, 0, 2000, () => ({ pitch: -5 }));
    assert.equal(u.result().passed, false);
  });

  it("lean_in: the face grows against its size in the window", () => {
    const c = check("lean_in");
    feed(c, 0, 500, () => ({ faceSize: 0.2 }));
    feed(c, 500, 2000, () => ({ faceSize: 0.28 }));
    assert.equal(c.result().passed, true);
    const d = check("lean_in");
    feed(d, 0, 3000, () => ({ faceSize: 0.2 }));
    assert.equal(d.result().passed, false);
  });

  it("faceSize: the mesh's width", () => {
    assert.equal(faceSize([{ x: 0.3, y: 0 }, { x: 0.5, y: 1 }]), 0.2);
    assert.equal(faceSize([]), undefined);
  });
});

/** a hand: wrist at (0.5, 0.8), fingers up; curled ones end near the wrist */
function hand(curled: number): NormPoint[] {
  const pts: NormPoint[] = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.7 }));
  pts[0] = { x: 0.5, y: 0.8 };
  [
    [8, 6],
    [12, 10],
    [16, 14],
    [20, 18],
  ].forEach(([tip, pip], i) => {
    pts[pip!] = { x: 0.45 + i * 0.03, y: 0.7 };
    pts[tip!] = { x: 0.45 + i * 0.03, y: i < curled ? 0.76 : 0.6 };
  });
  return pts;
}

describe("gestures", () => {
  it("curledFingers", () => {
    assert.equal(curledFingers(hand(4)), 4);
    assert.equal(curledFingers(hand(0)), 0);
  });

  it("fist: from the viewer's hand landmarks", () => {
    const c = check("fist");
    feed(c, 0, 1500, () => ({ hands: [hand(4)] }));
    assert.equal(c.result().passed, true);
    const open = check("fist");
    feed(open, 0, 2000, () => ({ hands: [hand(1)] }));
    assert.equal(open.result().passed, false);
    assert.equal(open.result().hint, ACTION_HINTS.makeFist);
    // the hand model is off: unknown, never passes
    const none = check("fist");
    feed(none, 0, 2000, () => ({}));
    assert.equal(none.result().passed, false);
  });

  it("turn_around: shoulders seen, face not", () => {
    const back = pose({ leftShoulder: [0.4, 0.5], rightShoulder: [0.6, 0.5] });
    const c = check("turn_around");
    feed(c, 0, 1500, () => ({ facePresent: false, pose: back }));
    assert.equal(c.result().passed, true);
    const d = check("turn_around");
    feed(d, 0, 2000, () => ({ pose: back }));
    assert.equal(d.result().passed, false);
    assert.equal(d.result().hint, ACTION_HINTS.turnAround);
  });

  it("drink: hand at the mouth with the head back", () => {
    const c = check("drink");
    feed(c, 0, 1200, () => ({ handToMouth: true, pitch: 20 }));
    assert.equal(c.result().passed, true);
    const d = check("drink");
    feed(d, 0, 2000, () => ({ handToMouth: true, pitch: -5 }));
    assert.equal(d.result().passed, false);
    assert.equal(d.result().hint, ACTION_HINTS.headBack);
    // the cup hides the face: the hand alone counts
    const e = check("drink");
    feed(e, 0, 1200, () => ({ facePresent: false, handToMouth: true }));
    assert.equal(e.result().passed, true);
  });
});

describe("speech prompts", () => {
  const sp = (over: Partial<PromptSpec>): PromptSpec => spec({ check: "repeat", start: 0, end: 10, ...over });
  function said(s: PromptSpec, ...texts: string[]) {
    const c = createSpeechCheck(s);
    c.begin(0);
    texts.forEach((text, i) => c.push({ t: 100 + i, text, final: true }));
    return c.result();
  }

  it("countPhrase counts repetitions in order", () => {
    assert.equal(countPhrase("I obey", "i obey i obey i obey"), 3);
    assert.equal(countPhrase("I obey", "i obey you"), 1);
    assert.equal(countPhrase("good girls obey", "good girls obey good girl obey"), 2);
    assert.equal(countPhrase("I obey", "nothing here"), 0);
  });

  it("repeat ×N: finals add up", () => {
    const s = sp({ title: "I obey", count: 3 });
    assert.equal(said(s, "i obey i obey").passed, false);
    assert.equal(said(s, "i obey i obey", "i obey").passed, true);
    assert.equal(said(s, "i obey i obey").detail, "said 2 of 3 times");
  });

  it("say: every keyword group, any alternative", () => {
    assert.deepEqual(parseKeywords("love/adore, you"), [["love", "adore"], ["you"]]);
    const s = sp({ check: "say", title: "love/adore, you" });
    assert.equal(said(s, "i really adore you").passed, true);
    assert.equal(said(s, "i adore").passed, false);
    assert.equal(said(s, "i adore", "you know it").passed, true);
    assert.equal(said(sp({ check: "say", title: "confess" }), "i confess everything").passed, true);
  });

  it("answer: yes / no, or either", () => {
    assert.equal(yesNo("yes mistress"), "yes");
    assert.equal(yesNo("i do not"), "no");
    assert.equal(yesNo("nope"), "no");
    assert.equal(yesNo("hmm maybe"), undefined);
    assert.equal(said(sp({ check: "answer", title: "yes" }), "yes mistress").passed, true);
    assert.equal(said(sp({ check: "answer", title: "yes" }), "no").passed, false);
    assert.equal(said(sp({ check: "answer", title: "Do you obey?" }), "no").passed, true);
    assert.equal(said(sp({ check: "answer", title: "Do you obey?" }), "maybe").passed, false);
  });

  it("grammarFor: say keywords and yes/no words", () => {
    const g = grammarFor([sp({ check: "say", title: "love/adore" }), sp({ check: "answer", title: "yes" }), sp({ title: "I obey 5" })]);
    for (const w of ["love", "adore", "yes", "no", "i obey five", "[unk]"]) assert.ok(g.includes(w), w);
  });
});

describe("prompt specs from titles", () => {
  const marker = (over: Partial<MarkerInput>): MarkerInput => ({ id: "m", title: "", seconds: 10, ...over });

  it("parseRepeatTitle", () => {
    assert.deepEqual(parseRepeatTitle("I obey ×5"), { phrase: "I obey", count: 5 });
    assert.deepEqual(parseRepeatTitle("I obey x3"), { phrase: "I obey", count: 3 });
    assert.deepEqual(parseRepeatTitle("relax"), { phrase: "relax", count: 1 });
    assert.deepEqual(parseRepeatTitle("I am 5"), { phrase: "I am 5", count: 1 });
  });

  it("repeat count, {performer}, say / answer windows", () => {
    const specs = promptSpecs(
      [
        marker({ id: "a", check: "repeat", title: "Thank you {performer} ×2" }),
        marker({ id: "b", check: "say", title: "love" }),
        marker({ id: "c", check: "answer", title: "yes", seconds: 20, endSeconds: 22 }),
      ],
      { performerNames: ["Jane Doe"] },
    );
    const by = Object.fromEntries(specs.map((s) => [s.markerId, s]));
    assert.equal(by.a!.title, "Thank you Jane Doe");
    assert.equal(by.a!.count, 2);
    assert.equal(by.b!.end, 18);
    assert.equal(by.c!.end, 25); // explicit end + the speech tail
    // no performer known: the prompt is skipped
    assert.equal(promptSpecs([marker({ check: "repeat", title: "{performer}" })]).length, 0);
  });

  it("schedule: mic for say / answer, hands for fist", () => {
    assert.ok(isSpeechCheck("say") && isSpeechCheck("answer") && !isSpeechCheck("gaze"));
    const say = spec({ check: "say", title: "love", start: 10, end: 18 });
    assert.equal(scheduleChecks([{ spec: say, phase: "active" }], 12).mic, true);
    const fist = spec({ check: "action", action: "fist", start: 10, end: 15 });
    assert.equal(scheduleChecks([{ spec: fist, phase: "active" }], 12).viewerHands, true);
    assert.equal(scheduleChecks([{ spec: { ...fist, action: "sniff" }, phase: "active" }], 12).viewerHands, true);
    for (const [action, hands, needs] of [
      ["slap_face", true, { face: false, pose: true }],
      ["hand_on_throat", true, { face: false, pose: true }],
      ["kiss_screen", false, { face: true, pose: false }],
    ] as const) {
      const s = scheduleChecks([{ spec: { ...fist, action }, phase: "active" }], 12);
      assert.equal(s.viewerHands, hands, action);
      assert.deepEqual(s.viewerNeeds, needs, action);
    }
    assert.equal(scheduleChecks([{ spec: fist, phase: "passed" }], 12).viewerHands, false);
    const sel = selectSpecs([say], { speechEnabled: false, videoAnalysis: true });
    assert.equal(sel.skipped.length, 1);
  });
});
