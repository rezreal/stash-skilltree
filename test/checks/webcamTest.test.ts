import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  createWebcamTester,
  groupsNeedHands,
  isSlowRate,
  MOVEMENT_SHOW_MS,
  readingOk,
  readingText,
  WEBCAM_ACTIONS,
  WEBCAM_GROUPS,
  webcamActionsIn,
  webcamCountText,
  webcamGroupOf,
  webcamStateText,
  webcamTestSpec,
  type WebcamTester,
} from "../../src/checks/webcamTest.ts";
import { ACTION_HINTS, ACTION_THRESHOLDS, LIVE_HINTS, createActionCheck, isMovementAction } from "../../src/prompts/actionCheck.ts";
import { modelsFor } from "../../src/prompts/cameraPick.ts";
import { POSTURE_HINTS } from "../../src/prompts/posture.ts";
import { PROMPT_ACTIONS, TOY_ACTIONS } from "../../src/prompts/types.ts";
import type { NormPoint, ViewerAction, ViewerFrame } from "../../src/prompts/types.ts";
import { pose } from "../prompts/fixtures.ts";

const STEP = 66; // 15 Hz, the action rate
type Over = Parameters<typeof pose>[0];
type FrameAt = (t: number) => Partial<ViewerFrame>;

/** a face looking at the camera, nothing special, moving a little */
const NEUTRAL: Partial<ViewerFrame> = {
  eyeBlinkLeft: 0.4,
  eyeBlinkRight: 0.4,
  jawOpen: 0.25,
  mouthSmile: 0.1,
  pitch: 0,
  yaw: 0,
  faceSize: 0.2,
  motion: 0.02,
  handRaised: false,
  handToMouth: false,
  handToNose: false,
  hands: [],
};
const DESK: Over = { nose: [0.5, 0.3], leftEye: [0.48, 0.28], rightEye: [0.52, 0.28], leftShoulder: [0.4, 0.5], rightShoulder: [0.6, 0.5] };
const STANDING: Over = {
  nose: [0.5, 0.15],
  leftShoulder: [0.45, 0.25],
  rightShoulder: [0.55, 0.25],
  leftElbow: [0.44, 0.38],
  rightElbow: [0.56, 0.38],
  leftWrist: [0.44, 0.5],
  rightWrist: [0.56, 0.5],
  leftHip: [0.47, 0.5],
  rightHip: [0.53, 0.5],
  leftKnee: [0.47, 0.7],
  rightKnee: [0.53, 0.7],
  leftAnkle: [0.47, 0.9],
  rightAnkle: [0.53, 0.9],
};
const TABLE: Over = { leftShoulder: [0.6, 0.5], leftElbow: [0.6, 0.63], leftWrist: [0.6, 0.77], leftHip: [0.35, 0.5], leftKnee: [0.35, 0.75], leftAnkle: [0.15, 0.77], nose: [0.7, 0.53] };
const HEELS: Over = { leftShoulder: [0.5, 0.35], leftHip: [0.5, 0.6], leftKnee: [0.65, 0.68], leftAnkle: [0.48, 0.7] };
const LYING: Over = { leftShoulder: [0.3, 0.8], leftElbow: [0.4, 0.82], leftWrist: [0.5, 0.83], leftHip: [0.55, 0.8], leftKnee: [0.72, 0.81], leftAnkle: [0.88, 0.82], nose: [0.22, 0.76] };
const LAP: Over = { ...DESK, leftHip: [0.42, 0.8], rightHip: [0.58, 0.8] };
/** shoulders 0.2 apart in a 4:3 frame: 0.267 per shoulder width */
const lapHand = (t: number, amp: number): NormPoint[] => pose({ ...LAP, rightWrist: [0.5, 0.82 + amp * Math.sin((2 * Math.PI * 2 * t) / 1000)] });
const wave = (t: number, amp: number) => amp * Math.sin((2 * Math.PI * t) / 1000);
/** a curled hand: every fingertip nearer the wrist than its middle joint */
const FIST: NormPoint[] = Array.from({ length: 21 }, (_, i) => ({ x: 0.5, y: i === 0 ? 0.8 : [8, 12, 16, 20].includes(i) ? 0.7 : 0.6 }));
const body = (over: Over): FrameAt => () => ({ pose: pose(over) });
const still: FrameAt = () => ({});

/** what the viewer does for each action; `off` is what doesn't count (default: NEUTRAL, standing) */
const ACTS: Record<ViewerAction, { on: FrameAt; off?: FrameAt }> = {
  nod: { on: (t) => ({ pitch: wave(t, 6) }) },
  shake_head: { on: (t) => ({ yaw: wave(t, 8) }) },
  eyes_closed: { on: () => ({ eyeBlinkLeft: 0.8, eyeBlinkRight: 0.7 }) },
  eyes_open: { on: () => ({ eyeBlinkLeft: 0.1, eyeBlinkRight: 0.1 }) },
  hand_raised: { on: () => ({ handRaised: true, handRaise: 0.3 }) },
  still: { on: () => ({ motion: 0.001 }) },
  mouth_open: { on: () => ({ jawOpen: 0.6 }) },
  mouth_closed: { on: () => ({ jawOpen: 0.02 }) },
  hand_to_mouth: { on: () => ({ handToMouth: true, handToMouthReach: 0.5 }) },
  stroking: { on: (t) => ({ pose: lapHand(t, 0.05) }), off: () => ({ pose: lapHand(0, 0) }) },
  hands_off: { on: () => ({ pose: pose({ ...LAP, leftWrist: [0.8, 0.7], rightWrist: [0.2, 0.7] }) }), off: (t) => ({ pose: lapHand(t, 0.05) }) },
  arms_up: { on: body({ ...DESK, leftWrist: [0.4, 0.05], rightWrist: [0.6, 0.08] }) },
  hands_on_head: { on: body({ ...DESK, leftWrist: [0.47, 0.2], rightWrist: [0.53, 0.2], leftElbow: [0.3, 0.3], rightElbow: [0.7, 0.3] }) },
  hands_together: { on: body({ ...DESK, leftWrist: [0.49, 0.65], rightWrist: [0.51, 0.66] }) },
  kneel: { on: body(HEELS) },
  kneel_sit: { on: body(HEELS) },
  stand: { on: body(STANDING), off: body({ ...STANDING, leftKnee: [0.55, 0.62], rightKnee: [0.6, 0.62] }) },
  lie_down: { on: body(LYING) },
  cat: { on: body({ ...TABLE, nose: [0.68, 0.62] }) },
  cow: { on: body({ ...TABLE, nose: [0.7, 0.42] }) },
  puppy: { on: body({ ...TABLE, leftShoulder: [0.6, 0.72], leftElbow: [0.72, 0.75], leftWrist: [0.85, 0.77], nose: [0.68, 0.77] }), off: body(TABLE) },
  down_dog: {
    on: body({ leftWrist: [0.75, 0.85], leftElbow: [0.7, 0.75], leftShoulder: [0.65, 0.65], leftHip: [0.45, 0.35], leftKnee: [0.38, 0.6], leftAnkle: [0.3, 0.85] }),
    off: body(TABLE),
  },
  plank: {
    on: body({ leftShoulder: [0.7, 0.6], leftElbow: [0.7, 0.72], leftWrist: [0.7, 0.84], leftHip: [0.45, 0.66], leftKnee: [0.3, 0.7], leftAnkle: [0.15, 0.74] }),
    off: body(TABLE),
  },
  plow: { on: body({ leftShoulder: [0.47, 0.82], leftHip: [0.45, 0.5], leftKnee: [0.6, 0.62], leftAnkle: [0.75, 0.8], nose: [0.55, 0.8] }), off: body(TABLE) },
  straddle: {
    on: body({ leftShoulder: [0.42, 0.35], rightShoulder: [0.58, 0.35], leftHip: [0.45, 0.62], rightHip: [0.55, 0.62], leftKnee: [0.3, 0.7], rightKnee: [0.7, 0.7], leftAnkle: [0.12, 0.8], rightAnkle: [0.88, 0.8] }),
  },
  straddle_up: {
    on: body({ leftShoulder: [0.43, 0.3], rightShoulder: [0.57, 0.3], leftHip: [0.46, 0.6], rightHip: [0.54, 0.6], leftKnee: [0.33, 0.45], rightKnee: [0.67, 0.45], leftAnkle: [0.2, 0.3], rightAnkle: [0.8, 0.3] }),
  },
  child: { on: body({ leftShoulder: [0.55, 0.74], leftHip: [0.32, 0.72], leftKnee: [0.5, 0.8], leftAnkle: [0.3, 0.82], nose: [0.65, 0.8] }) },
  forward_fold: { on: body({ leftShoulder: [0.53, 0.7], leftHip: [0.5, 0.4], leftKnee: [0.5, 0.65], leftAnkle: [0.5, 0.9] }) },
  happy_baby: { on: body({ ...LYING, leftKnee: [0.365, 0.628], leftAnkle: [0.365, 0.378], leftElbow: [0.33, 0.6], leftWrist: [0.37, 0.4] }), off: body(LYING) },
  savasana: { on: body(LYING), off: body(TABLE) },
  hastasana: { on: body({ ...STANDING, leftElbow: [0.43, 0.12], rightElbow: [0.57, 0.12], leftWrist: [0.42, 0.0], rightWrist: [0.58, 0.0] }) },
  warrior: {
    on: body({
      leftShoulder: [0.45, 0.3], rightShoulder: [0.55, 0.3], leftElbow: [0.37, 0.3], rightElbow: [0.63, 0.3], leftWrist: [0.29, 0.3], rightWrist: [0.71, 0.31],
      leftHip: [0.47, 0.52], rightHip: [0.53, 0.52], leftKnee: [0.33, 0.58], rightKnee: [0.6, 0.66], leftAnkle: [0.33, 0.8], rightAnkle: [0.67, 0.8],
    }),
  },
  tree: { on: body({ ...STANDING, leftKnee: [0.38, 0.62], leftAnkle: [0.51, 0.6] }) },
  cobra: { on: body({ leftShoulder: [0.62, 0.62], leftElbow: [0.63, 0.72], leftWrist: [0.62, 0.82], leftHip: [0.45, 0.8], leftKnee: [0.3, 0.81], leftAnkle: [0.15, 0.82], nose: [0.7, 0.5] }), off: body(LYING) },
  butterfly: {
    on: body({ leftShoulder: [0.44, 0.35], rightShoulder: [0.56, 0.35], leftHip: [0.47, 0.62], rightHip: [0.53, 0.62], leftKnee: [0.3, 0.66], rightKnee: [0.7, 0.66], leftAnkle: [0.48, 0.72], rightAnkle: [0.52, 0.72] }),
  },
  shoulder_stand: { on: body({ leftShoulder: [0.5, 0.82], leftHip: [0.52, 0.5], leftKnee: [0.53, 0.3], leftAnkle: [0.54, 0.1], nose: [0.4, 0.8] }), off: body(LYING) },
  blink: { on: (t) => (t % 1000 < 200 ? { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 } : { eyeBlinkLeft: 0.1, eyeBlinkRight: 0.1 }) },
  no_blink: {
    on: () => ({ eyeBlinkLeft: 0.1, eyeBlinkRight: 0.1 }),
    off: (t) => (t % 1000 < 200 ? { eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 } : { eyeBlinkLeft: 0.1, eyeBlinkRight: 0.1 }),
  },
  smile: { on: () => ({ mouthSmile: 0.7 }) },
  head_down: { on: () => ({ pitch: -25 }) },
  lean_in: { on: () => ({ faceSize: 0.55 }) },
  sit: { on: body({ leftShoulder: [0.5, 0.3], leftHip: [0.5, 0.6], leftKnee: [0.7, 0.62] }) },
  all_fours: { on: body(TABLE) },
  bow: { on: body({ leftShoulder: [0.4, 0.5], rightShoulder: [0.6, 0.5], nose: [0.5, 0.52] }) },
  salute: { on: body({ ...DESK, rightWrist: [0.57, 0.3], rightIndex: [0.55, 0.28], rightElbow: [0.72, 0.45] }) },
  palms: { on: body({ ...DESK, leftWrist: [0.38, 0.45], rightWrist: [0.62, 0.45], leftIndex: [0.38, 0.38], rightIndex: [0.62, 0.38] }), off: body({ ...DESK, leftWrist: [0.38, 0.95], rightWrist: [0.62, 0.95] }) },
  fist: { on: () => ({ hands: [FIST] }) },
  turn_around: { on: () => ({ facePresent: false, pose: pose(STANDING) }) },
  drink: { on: () => ({ handToMouth: true, handToMouthReach: 0.4, pitch: 15 }) },
  sniff: { on: () => ({ handToNose: true, handToNoseReach: 0.6 }) },
  hug_self: { on: body({ ...DESK, leftWrist: [0.57, 0.58], rightWrist: [0.43, 0.58] }), off: body({ ...DESK, leftWrist: [0.4, 0.52], rightWrist: [0.6, 0.52] }) },
  slap_face: { on: (t) => ({ handToCheekReach: [t % 1000 < 200 ? 0.6 : 3, 4] }), off: () => ({ handToCheekReach: [0.6, 4] }) },
  kiss_screen: { on: () => ({ mouthPucker: 0.8, faceSize: 0.4 }), off: () => ({ mouthPucker: 0.8 }) },
  hand_on_throat: { on: () => ({ handToThroatReach: 0.5 }), off: () => ({ handToThroatReach: 1.25 }) },
};

function feed(t: WebcamTester, from: number, to: number, act: FrameAt): number {
  let at = from;
  for (; at < to; at += STEP) t.push({ t: at, facePresent: true, personPresent: true, pose: pose(STANDING), ...NEUTRAL, ...act(at) });
  return at;
}

describe("the list of checks", () => {
  it("covers every prompt action except Toy Sync's, each in one group", () => {
    const listed = WEBCAM_GROUPS.flatMap((g) => webcamActionsIn(g.id));
    assert.deepEqual([...listed].sort(), PROMPT_ACTIONS.filter((a) => !(TOY_ACTIONS as readonly string[]).includes(a)).sort());
    assert.ok(WEBCAM_ACTIONS.includes("sniff"));
    assert.equal(webcamGroupOf("sniff"), "hands");
  });

  it("uses the spec a clip's marker would get", () => {
    const s = webcamTestSpec("kneel");
    assert.deepEqual([s.check, s.action, s.start, s.end, s.holdSec], ["action", "kneel", 0, 5, 2]);
  });

  it("the hand model is only needed where fist, sniff and stroking are shown", () => {
    assert.equal(groupsNeedHands(["hands"]), true);
    assert.equal(groupsNeedHands(WEBCAM_GROUPS.map((g) => g.id)), true);
    assert.equal(groupsNeedHands(["stroke"]), true);
    assert.equal(groupsNeedHands(["face", "head", "body", "yoga"]), false);
  });
});

describe("frames to results", () => {
  for (const action of WEBCAM_ACTIONS) {
    it(`${action}: not detected, then detected and counted`, () => {
      const { on, off = still } = ACTS[action];
      const t = createWebcamTester();
      let now = feed(t, 0, 3000, off);
      const before = t.row(action, now);
      assert.notEqual(before.state, "detected");
      assert.equal(before.count, 0);
      now = feed(t, now, now + 5000, on);
      const after = t.row(action, now);
      assert.equal(after.state, "detected");
      assert.ok(isMovementAction(action) ? after.count >= 3 : after.count === 1, `count ${after.count}`);
      assert.ok(after.lastAt! > 3000);
    });

    it(`${action}: passes on frames with only the models a clip runs for it`, () => {
      const needs = modelsFor(action);
      const check = createActionCheck(webcamTestSpec(action));
      const FACE = ["eyeBlinkLeft", "eyeBlinkRight", "jawOpen", "mouthSmile", "mouthPucker", "lips", "pitch", "yaw", "roll", "faceSize"] as const;
      const BODY = ["pose", "world", "handRaised", "handRaise", "handToMouth", "handToMouthReach", "handToNose", "handToNoseReach", "head", "handToCheekReach", "cheekHands", "handToThroatReach"] as const;
      for (let at = 0; at < 4000; at += STEP) {
        const f: ViewerFrame = { t: at, facePresent: true, personPresent: true, pose: pose(STANDING), ...NEUTRAL, ...ACTS[action].on(at) };
        if (!needs.pose) for (const k of BODY) delete f[k];
        if (!needs.face) {
          for (const k of FACE) delete f[k];
          f.facePresent = false;
        }
        check.push(f);
      }
      assert.equal(check.result().passed, true);
    });

    it(`${action}: agrees with the check a clip runs`, () => {
      const check = createActionCheck(webcamTestSpec(action));
      const t = createWebcamTester();
      let first: number | undefined;
      for (let at = 0; at < 4000; at += STEP) {
        const f: ViewerFrame = { t: at, facePresent: true, personPresent: true, pose: pose(STANDING), ...NEUTRAL, ...ACTS[action].on(at) };
        check.push(f);
        t.push(f);
        if (first === undefined && check.result().passed) first = at;
        const row = t.row(action, at);
        assert.equal(row.count > 0, first !== undefined, `at ${at}`);
        if (row.count === 1) assert.equal(row.lastAt, first);
      }
      assert.notEqual(first, undefined);
    });
  }
});

describe("held actions and movements", () => {
  it("a held action counts once per hold, after its hold time", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 500, ACTS.sniff.on);
    const holding = t.row("sniff", now);
    assert.equal(holding.state, "holding");
    assert.equal(holding.needMs, ACTION_THRESHOLDS.sniffMaxSec * 1000);
    assert.match(webcamStateText(holding), /^Hold it 0\.\d of 0\.8 s$/);
    now = feed(t, now, 6000, ACTS.sniff.on);
    assert.equal(t.row("sniff", now).count, 1);
    // a flicker neither ends the hold nor counts again
    now = feed(t, now, now + 150, still);
    assert.equal(t.row("sniff", now).state, "detected");
    now = feed(t, now, now + 2000, ACTS.sniff.on);
    assert.equal(t.row("sniff", now).count, 1);
    // let go, then again
    now = feed(t, now, now + 1000, still);
    assert.equal(t.row("sniff", now).state, "no");
    now = feed(t, now, now + 2000, ACTS.sniff.on);
    assert.equal(t.row("sniff", now).count, 2);
  });

  it("a movement shows for a moment, the count and time stay", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 3000, ACTS.nod.on);
    const row = t.row("nod", now);
    assert.equal(row.state, "detected");
    now = feed(t, now, now + MOVEMENT_SHOW_MS + 200, still);
    const later = t.row("nod", now);
    assert.equal(later.state, "no");
    assert.ok(later.count >= row.count);
    assert.match(webcamCountText(later, later.lastAt! + 12_500)!, /^\d× · last 12 s ago$/);
  });

  it("a blink starts the no-blink check over", () => {
    const t = createWebcamTester();
    const open = ACTS.no_blink.on;
    let now = feed(t, 0, 1000, open);
    assert.equal(t.row("no_blink", now).state, "holding");
    now = feed(t, now, now + 200, () => ({ eyeBlinkLeft: 0.9, eyeBlinkRight: 0.9 }));
    assert.equal(t.row("no_blink", now).state, "no");
    now = feed(t, now, now + 4500, open);
    assert.equal(t.row("no_blink", now).count, 1);
  });

  it("reset clears counts and running holds", () => {
    const t = createWebcamTester();
    const now = feed(t, 0, 3000, (at) => ({ ...ACTS.nod.on(at), ...ACTS.sniff.on(at) }));
    assert.ok(t.row("nod", now).count > 0 && t.row("sniff", now).count > 0);
    t.reset();
    for (const a of WEBCAM_ACTIONS) {
      const r = t.row(a, now);
      assert.deepEqual([r.count, r.lastAt, r.state], [0, undefined, "unknown"], a);
      assert.equal(webcamCountText(r, now), undefined);
    }
  });
});

describe("why something isn't recognised", () => {
  it("measured values stand against the check's own limit", () => {
    const t = createWebcamTester();
    const now = feed(t, 0, 1000, () => ({ handToNoseReach: 1.84, mouthSmile: 0.249, pitch: -12 }));
    const [nose] = t.row("sniff", now).readings;
    assert.deepEqual(readingText(nose!), { value: "Hand to nose 1.9×", need: "needs 1.0× or less" });
    const [smile] = t.row("smile", now).readings;
    assert.equal(smile!.limit, ACTION_THRESHOLDS.smileMin);
    // never rounded up to the limit it misses
    assert.deepEqual(readingText(smile!), { value: "Smile 0.24", need: "needs 0.25 or more" });
    assert.deepEqual(readingText(t.row("head_down", now).readings[0]!), { value: "Head tilt -12°", need: "needs -15° or less" });
  });

  it("a small nod shows its size", () => {
    const t = createWebcamTester();
    const now = feed(t, 0, 4000, (at) => ({ pitch: wave(at, 2.5) }));
    const row = t.row("nod", now);
    assert.equal(row.count, 0);
    assert.ok(row.readings[0]!.value > 4 && row.readings[0]!.value < 5.1, `${row.readings[0]!.value}`);
    assert.equal(row.readings[0]!.limit, 8);
  });

  it("a recognised nod or stroke shows its whole size, and nothing of it once at rest", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 3000, (at) => ({ ...ACTS.nod.on(at), ...ACTS.stroking.on(at) }));
    const nod = t.row("nod", now).readings[0]!;
    assert.ok(nod.value > 10 && nod.value <= 12.01, `${nod.value}`); // +-6 degrees
    const stroke = t.row("stroking", now).readings[0]!;
    assert.ok(stroke.value > 0.42 && stroke.value < 0.5, `${stroke.value}`); // 0.1 of the height, the torso 0.32
    now = feed(t, now, now + 3000, (at) => ({ pitch: at % 132 ? 0.2 : 0, pose: lapHand(0, 0) }));
    assert.ok(t.row("nod", now).readings[0]!.value < 6.5);
    // resting at the crotch isn't hands off
    assert.equal(t.row("hands_off", now).state, "no");
    assert.equal(t.row("hands_off", now).hint, ACTION_HINTS.offCrotch);
    assert.equal(readingOk(t.row("hands_off", now).readings[0]!), false);
    // the row keeps its reading while a movement is counted
    for (let i = 0; i < 40; i++) {
      now = feed(t, now, now + 1, ACTS.nod.on);
      assert.equal(t.row("nod", now).readings.length, 1);
    }
  });

  it("shows a steady stroke speed while stroking, and none at rest", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 4000, ACTS.stroking.on); // 2 strokes a second
    assert.equal(t.row("stroking", now).strokesPerMin, 120);
    now = feed(t, now, now + 4000, ACTS.stroking.off!);
    assert.equal(t.row("stroking", now).strokesPerMin, undefined);
    assert.equal(t.row("hands_off", now).strokesPerMin, undefined);
  });

  it("a small stroke shows its size, a hand away from the lap a hint", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 3000, (at) => ({ pose: lapHand(at, 0.008) }));
    const row = t.row("stroking", now);
    assert.equal(row.state, "no");
    assert.ok(row.readings[0]!.value > 0 && row.readings[0]!.value < row.readings[0]!.limit);
    now = feed(t, now, now + 500, () => ({ pose: pose({ ...LAP, rightWrist: [0.5, 0.3] }) }));
    assert.equal(t.row("stroking", now).hint, LIVE_HINTS.handToLap);
  });

  it("a stroke camera calibration is used", () => {
    const stroke = { v: 1, hand: "right", cx: 0, cy: -1.5, amplitude: 0.2, rateHz: 2, savedAt: "" } as const;
    const t = createWebcamTester({ stroke });
    const now = feed(t, 0, 3000, ACTS.stroking.on); // not where the calibration has them
    assert.equal(t.row("stroking", now).count, 0);
  });

  it("poses say what is missing at once", () => {
    const t = createWebcamTester();
    t.push({ t: 0, facePresent: true, personPresent: true, pose: pose(STANDING) });
    assert.equal(t.row("arms_up", 0).hint, POSTURE_HINTS.armsUp);
  });

  it("no face: face checks can't tell, body checks go on", () => {
    const t = createWebcamTester();
    const now = feed(t, 0, 3000, () => ({ facePresent: false }));
    for (const a of ["nod", "blink", "smile", "eyes_open", "still"] as const) {
      const r = t.row(a, now);
      assert.deepEqual([r.state, r.hint, r.readings], ["unknown", LIVE_HINTS.showFace, []], a);
    }
    assert.equal(t.row("stand", now).state, "detected");
  });

  it("no hands: the reason depends on whether the hand model runs", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 500, () => ({ hands: undefined }) as unknown as Partial<ViewerFrame>);
    assert.deepEqual([t.row("fist", now).state, t.row("fist", now).hint], ["unknown", LIVE_HINTS.handModel]);
    now = feed(t, now, now + 500, still);
    assert.deepEqual([t.row("fist", now).state, t.row("fist", now).hint], ["unknown", "Show your hand to the camera"]);
    assert.equal(t.basis(now).handModel, true);
  });
});

describe("what the camera sees", () => {
  it("face, body, hands, presence and the measured rate", () => {
    const t = createWebcamTester();
    assert.deepEqual(t.basis(0), { presence: { present: false, reason: "no-frames" }, face: false, body: false, hands: 0, legs: 0, feet: 0, handModel: false, dark: false, rates: [undefined, undefined] });
    let now = feed(t, 0, 3000, () => ({ hands: [FIST] }));
    const b = t.basis(now);
    assert.deepEqual([b.presence.present, b.face, b.body, b.hands], [true, true, true, 1]);
    assert.ok(Math.abs(b.rate! - 1000 / STEP) < 0.01);
    assert.equal(isSlowRate(b.rate, 15), false);
    assert.equal(isSlowRate(8, 15), true);
    // an empty room
    now = feed(t, now, now + 3000, () => ({ facePresent: false, personPresent: false, pose: undefined }) as unknown as Partial<ViewerFrame>);
    const empty = t.basis(now);
    assert.deepEqual([empty.presence.reason, empty.face, empty.body, empty.hands], ["absent", false, false, 0]);
    // pictures stopped
    assert.equal(t.basis(now + 5000).rate, undefined);
    assert.equal(t.basis(now + 5000).presence.reason, "no-frames");
  });

  it("legs and feet by themselves: a yoga pose needs them, a body at a desk doesn't show them", () => {
    const of = (over: Over) => {
      const t = createWebcamTester();
      const now = feed(t, 0, 1000, body(over));
      const b = t.basis(now);
      return [b.body, b.legs, b.feet];
    };
    assert.deepEqual(of(STANDING), [true, 2, 2]);
    assert.deepEqual(of(DESK), [true, 0, 0]);
    // guessed below the picture's edge: the poses don't trust these points either
    assert.deepEqual(of({ ...STANDING, leftKnee: [0.47, 1.1, 0.3], rightKnee: [0.53, 1.1, 0.3], leftAnkle: [0.47, 1.4, 0.1], rightAnkle: [0.53, 1.4, 0.1] }), [true, 0, 0]);
    // cut off below the knees
    assert.deepEqual(of({ ...STANDING, leftAnkle: [0.47, 1.1, 0.2], rightAnkle: [0.53, 1.1, 0.2] }), [true, 2, 0]);
    // side-on, one side hides the other
    assert.deepEqual(of(TABLE), [true, 1, 1]);
  });

  it("a head alone is no body", () => {
    const t = createWebcamTester();
    const head = Array.from({ length: 33 }, (_, i) => ({ x: 0.5, y: 0.5, visibility: i <= 10 ? 0.99 : 0.1 }));
    const now = feed(t, 0, 1000, () => ({ pose: head }));
    assert.deepEqual([t.basis(now).presence.present, t.basis(now).body], [true, false]);
  });

  it("legs only one of two cameras sees are found", () => {
    const t = createWebcamTester();
    let now = 0;
    for (; now < 1000; now += STEP) {
      t.push({ t: now, facePresent: true, personPresent: true, pose: pose(DESK), ...NEUTRAL });
      t.push({ t: now + 20, camera: 1, facePresent: true, personPresent: true, pose: pose(STANDING), ...NEUTRAL });
    }
    assert.deepEqual([t.basis(now).legs, t.basis(now).feet], [2, 2]);
  });
});

describe("results don't flicker", () => {
  it("a held check at its limit changes at most once", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 1000, () => ({ handRaised: false }));
    const seen: string[] = [];
    for (let i = 0; i < 40; i++) {
      now = feed(t, now, now + STEP, () => ({ handRaised: i % 2 === 0 }));
      seen.push(t.row("hand_raised", now).state);
    }
    assert.ok(seen.filter((s, i) => i > 0 && s !== seen[i - 1]).length <= 1, seen.join(" "));
  });

  it("face, body and hands survive a missed frame, not a longer absence", () => {
    const t = createWebcamTester();
    let now = feed(t, 0, 1000, () => ({ hands: [FIST] }));
    now = feed(t, now, now + STEP, () => ({ facePresent: false, pose: undefined, hands: [] }) as unknown as Partial<ViewerFrame>);
    assert.deepEqual([t.basis(now).face, t.basis(now).body, t.basis(now).hands], [true, true, 1]);
    now = feed(t, now, now + 1000, () => ({ facePresent: false, pose: undefined, hands: [] }) as unknown as Partial<ViewerFrame>);
    assert.deepEqual([t.basis(now).face, t.basis(now).body, t.basis(now).hands], [false, false, 0]);
  });
});
