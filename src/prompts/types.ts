// Contract for phase 4 (prompts): checking prompt markers - repeat after me,
// webcam actions, gaze targets on the person in the video. Shared by
// src/prompts (pure checkers + runner) and src/perception (browser adapters:
// MediaPipe, Vosk, getUserMedia), and the player that wires them together.

import type { Id, MarkerInput } from "../core/types.ts";
import type { ViewportPoint } from "../gaze/types.ts";
import type { PromptResult } from "../play/types.ts";

// say: free speech with keywords ("tell me you love me"); answer: a yes / no
// answer out loud (speechCheck.ts)
export type PromptCheck = "repeat" | "gaze" | "action" | "spend" | "mail" | "say" | "answer";

export const GAZE_TARGETS = [
  "eyes",
  "face",
  "mouth",
  "hands",
  "chest",
  "torso",
  "hips",
  "groin",
  "legs",
  "feet_floor",
  "screen_center",
  "off_screen",
  // no region: the viewer keeps the eyes closed (tracker presence without
  // gaze, or webcam blink blendshapes; see gazeCheck.ts)
  "eyes_closed",
] as const;
export type GazeTarget = (typeof GAZE_TARGETS)[number];

export const PROMPT_ACTIONS = [
  "nod",
  "shake_head",
  "eyes_closed",
  "eyes_open",
  "hand_raised",
  "still",
  // mouth (face blendshape jawOpen) and a hand at the mouth (pose)
  "mouth_open",
  "mouth_closed",
  "hand_to_mouth",
  // a wrist stroking at the lap, or not (stroke.ts; the stroke-camera calibration)
  "stroking",
  "hands_off",
  // body pose of the viewer (ViewerFrame.pose)
  "arms_up",
  "hands_on_head",
  "hands_together",
  "kneel",
  "kneel_sit",
  "stand",
  "lie_down",
  // yoga poses
  "cat",
  "cow",
  "puppy",
  "down_dog",
  "plank",
  "plow",
  "straddle",
  "straddle_up",
  "child",
  "forward_fold",
  "happy_baby",
  "savasana",
  "hastasana",
  "warrior",
  "tree",
  "cobra",
  "butterfly",
  "shoulder_stand",
  // face (blendshapes, head pose, face size; actionCheck.ts)
  "blink",
  "no_blink",
  "smile",
  "head_down",
  "lean_in",
  // body pose and gestures (posture.ts)
  "sit",
  "all_fours",
  "bow",
  "salute",
  // the viewer's hand landmarks (ViewerFrame.hands)
  "fist",
  "palms",
  // no face, the back to the camera
  "turn_around",
  // a hand at the mouth with the head tilted back
  "drink",
  // a hand held at the nose; only the gesture is judged
  "sniff",
  // a hand moving quickly to a cheek, pursed lips close to the camera, a hand
  // held at the throat; only the gesture is judged, never its force
  "slap_face",
  "kiss_screen",
  "hand_on_throat",
  // arms crossed, each hand on the opposite shoulder or upper arm (posture.ts)
  "hug_self",
  // Toy Sync's pressure sensor (toyCheck.ts): the edge then hands off, no orgasm, an orgasm
  "edge",
  "no_orgasm",
  "orgasm",
] as const;
export type PromptAction = (typeof PROMPT_ACTIONS)[number];

/** Actions judged from Toy Sync's pressure sensor (toyCheck.ts). */
export const TOY_ACTIONS = ["edge", "no_orgasm", "orgasm"] as const satisfies readonly PromptAction[];
export type ToyAction = (typeof TOY_ACTIONS)[number];

/** Actions judged from the viewer's camera frames: every action but the sensor's. */
export type ViewerAction = Exclude<PromptAction, ToyAction>;

export const isToyAction = (a: PromptAction | undefined): a is ToyAction => a !== undefined && (TOY_ACTIONS as readonly string[]).includes(a);

/**
 * What Toy Sync reports (src/integrations/toysync.ts), t in ms on the
 * performance.now() clock like ViewerFrame.t:
 * - sensor: a pressure reading arrived (the sensor is live)
 * - density: contractions per minute and the edge threshold (toysync:status)
 * - edge: Toy Sync took an edge (toysync:edge; only while its edging is armed)
 * - orgasm: Toy Sync detected one (toysync:orgasm); allowed = release was allowed then
 */
export type ToyEvent =
  | { type: "sensor"; t: number }
  | { type: "density"; t: number; density: number; threshold: number }
  | { type: "edge"; t: number }
  | { type: "orgasm"; t: number; allowed: boolean };

/** A prompt marker resolved for checking. */
export interface PromptSpec {
  markerId: Id;
  check: PromptCheck;
  /** video seconds */
  start: number;
  end: number;
  /** repeat: phrase to say; spend: amount as text; say: keywords; answer: yes / no or the question */
  title: string;
  /** repeat: times the phrase must be said, slap_face: slaps (title suffix "×N"; default 1) */
  count?: number;
  target?: GazeTarget;
  action?: PromptAction;
  /**
   * gaze: seconds the gaze must hold on the target (default 2; eyes_closed:
   * at most 1.5). Windows longer than 10 s are scored by share instead
   * (gazeCheck.ts); there it is the least time on target.
   */
  holdSec: number;
  /** marker override of the replay rule (see replayAllowed in runner.ts) */
  replay?: boolean;
}

export type PromptPhase = "upcoming" | "active" | "passed" | "failed" | "replaying";

export interface PromptProgress {
  spec: PromptSpec;
  phase: PromptPhase;
  /** 0..1 how far towards passing (hold time, phrase match, ...) */
  progress: number;
  /** replays used so far (max 1) */
  replays: number;
  /** not decided yet and a miss would be replayed (or is about to be): the video second it seeks back to */
  replayTo?: number;
  detail?: string;
  /** long gaze windows: share of the evidence time on target (see CheckResult.share) */
  share?: number;
  /** active body poses: what to change right now (see CheckResult.hint) */
  hint?: string;
}

// --- perception inputs ----------------------------------------------------------
// Coordinates are normalized to the source frame: (0,0) top-left, (1,1)
// bottom-right of the VIDEO frame (for the video person) or the WEBCAM frame
// (for the viewer).

export interface NormPoint {
  x: number;
  y: number;
  /** model visibility/presence 0..1 when available */
  visibility?: number;
}

/** A point in space, metres. */
export interface Point3 {
  x: number;
  y: number;
  z: number;
  visibility?: number;
}

/** The viewer's body from two webcams (perception/combine.ts): 33 pose points, y straight down, x to the first camera's right, z away from it. */
export interface Body3D {
  /** ms, like ViewerFrame.t */
  t: number;
  points: Point3[];
}

/**
 * How combining two webcams is going:
 * - searching: not enough of the body in both pictures yet
 * - disagree: the two bodies don't fit together (one is misread, or a camera was moved)
 * - same-side: the cameras look from too similar a direction to help each other
 * - combined
 */
export type CombineState = "searching" | "disagree" | "same-side" | "combined";

/** MediaPipe pose landmark indices (33-point BlazePose model) used here. */
export const POSE = {
  nose: 0,
  leftEye: 2,
  rightEye: 5,
  leftEar: 7,
  rightEar: 8,
  mouthLeft: 9,
  mouthRight: 10,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftPinky: 17,
  rightPinky: 18,
  leftIndex: 19,
  rightIndex: 20,
  leftThumb: 21,
  rightThumb: 22,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
  leftHeel: 29,
  rightHeel: 30,
  leftFootIndex: 31,
  rightFootIndex: 32,
} as const;

/** One analysed frame of the person in the video. */
export interface PersonFrame {
  /** video seconds the frame was taken at */
  videoTime: number;
  /** people found, largest first; each a 33-point pose (may be empty) */
  poses: NormPoint[][];
  /** face boxes (normalized) with eye centres when found, largest first */
  faces: { box: { x: number; y: number; w: number; h: number }; leftEye?: NormPoint; rightEye?: NormPoint; mouth?: NormPoint }[];
  /** hands (21-point landmarks), any person */
  hands: NormPoint[][];
}

/** One hand's place at both cheeks (the left and the right one in the picture). */
export interface CheekHand {
  /** the pose's left (0) or right (1) hand */
  hand: 0 | 1;
  /** the other hand is so near that the two may be mixed up */
  mixed?: boolean;
  /** reach: 1 = the edge of the zone; from: where the fingers are from the cheek's middle, in the zone's own size (x across the face, y down it) */
  at: [{ reach: number; from: { x: number; y: number } }, { reach: number; from: { x: number; y: number } }];
}

/** Where the viewer's face and neck are in the webcam picture (perception/gestureZones.ts); lengths in frame heights, x scaled by the aspect. */
export interface HeadPlace {
  aspect: number;
  /** a shoulder width */
  unit: number;
  nose: { x: number; y: number };
  /** the face's own "down", a unit vector */
  down: { x: number; y: number };
  /** how far the cheeks' middle is beside the nose (a turned head), shoulder widths */
  cheeks: number;
  mouth: { x: number; y: number };
  /** the middle between the shoulders */
  shoulders: { x: number; y: number };
}

/** One analysed webcam frame of the viewer. */
export interface ViewerFrame {
  /** ms, performance.now() timebase */
  t: number;
  facePresent: boolean;
  /** a face OR a body pose was detected */
  personPresent: boolean;
  /** 1: from the second webcam (checks/twoCameras.ts); absent or 0: the first or only one */
  camera?: 0 | 1;
  /** 33-point BlazePose landmarks of the viewer, normalized to the webcam frame, with visibility */
  pose?: NormPoint[];
  /** the body as this camera alone guesses it in space: metres, x right, y down, z away */
  world?: Point3[];
  /** the body combined from both webcams, and how that is going; absent with one */
  body?: Body3D;
  combine?: CombineState;
  /** the webcam picture is too dark to find the points well (perception/light.ts) */
  dark?: boolean;
  /** webcam frame width / height, to measure pose angles undistorted (default 4/3) */
  aspect?: number;
  /** 0..1 from face blendshapes (eyeBlinkLeft/Right) */
  eyeBlinkLeft?: number;
  eyeBlinkRight?: number;
  /** head rotation in degrees from the face transformation matrix */
  yaw?: number;
  pitch?: number;
  roll?: number;
  /** wrists above shoulders etc. */
  handRaised?: boolean;
  /** 0..1 from face blendshapes (jawOpen): 0 closed, about 0.5+ wide open */
  jawOpen?: number;
  /** how far the higher wrist is above its shoulder, frame heights (negative: below); why handRaised is or isn't */
  handRaise?: number;
  /** a hand at the mouth (pose); undefined when the pose can't tell */
  handToMouth?: boolean;
  /** the nearest hand's distance to the mouth, 1 = the reach that still counts as at the mouth */
  handToMouthReach?: number;
  /** a hand at the nose, down to just below the mouth (pose); undefined when the pose can't tell */
  handToNose?: boolean;
  /** the nearest finger's distance to the nose, 1 = the edge of the zone that counts as at the nose */
  handToNoseReach?: number;
  /** where the face and neck are (gestureZones.ts); kept for a moment while a hand hides them */
  head?: HeadPlace;
  /** the nearest hand's distance to the cheek on the left and on the right of the picture, 1 = the edge of the zone */
  handToCheekReach?: [number, number];
  /** the same for each hand, with where it is: a slap goes back where it came from, a hand passing by doesn't */
  cheekHands?: CheekHand[];
  /** the nearest hand's distance to the throat, 1 = the edge of the zone; over 1 at the mouth, chin or chest */
  handToThroatReach?: number;
  /** 0..1 from face blendshapes (mouthPucker): lips pursed as for a kiss */
  mouthPucker?: number;
  /** the lips in the face mesh: their middle, and half their width in frame widths */
  lips?: { x: number; y: number; half: number };
  /** 0..1 from face blendshapes (mean of mouthSmileLeft/Right) */
  mouthSmile?: number;
  /** width of the face (landmark box) in frame widths: grows as the viewer comes closer */
  faceSize?: number;
  /**
   * 21-point hand landmarks of the viewer, normalized to the webcam frame;
   * only while a prompt asks for them (ViewerSession.setHands), else undefined
   */
  hands?: NormPoint[][];
  /** mean landmark motion since the previous frame, normalized units */
  motion?: number;
  /**
   * Evidence from WebXR hand tracking in a headset (src/prompts/xrBody.ts)
   * instead of a webcam: the action checks read it in place of `pose`.
   */
  xr?: XRViewerEvidence;
}

/** Body poses the XR evidence judges (the rest are not checkable in a headset). */
export type XRPoseAction = "arms_up" | "hands_on_head" | "hands_together";

export interface XRViewerEvidence {
  /** per-pose verdicts; a pose action missing here is not checkable from XR */
  poses: Partial<Record<XRPoseAction, { state: "in" | "out" | "unknown"; hint?: string }>>;
  /**
   * the wrists body-relative like stroke.ts's wristRel (hip midpoint origin,
   * shoulder widths, y down), by the viewer's own left / right hand
   */
  hands: { left?: { x: number; y: number }; right?: { x: number; y: number } };
  /** why the hands can't be judged right now (lost tracking) */
  hint?: string;
}

/** Recognised speech from the local recognizer. */
export interface SpeechResult {
  /** ms, performance.now() timebase */
  t: number;
  text: string;
  final: boolean;
}

/** Where the video frame is drawn on the page (viewport CSS px). */
export interface VideoBox {
  /** the element's rect */
  left: number;
  top: number;
  width: number;
  height: number;
  /** intrinsic video size, for object-fit: contain letterboxing */
  videoWidth: number;
  videoHeight: number;
}

/** A target region on the page, viewport CSS px. */
export type Region =
  | { kind: "ellipse"; cx: number; cy: number; rx: number; ry: number }
  | { kind: "polygon"; points: ViewportPoint[] }
  | { kind: "outside"; of: { left: number; top: number; right: number; bottom: number } };

/** Where the video content is actually drawn (viewport CSS px). */
export interface ContentRect {
  left: number;
  top: number;
  width: number;
  height: number;
  right: number;
  bottom: number;
}

/** State of one checker (gaze, repeat, action). */
export interface CheckResult {
  passed: boolean;
  /** 0..1 towards passing */
  progress: number;
  detail: string;
  /** long (sustained) gaze windows: share 0..1 of the evidence time on target; absent before any evidence */
  share?: number;
  /** body poses: what to change right now to be in the pose ("Sit back onto your heels") */
  hint?: string;
}

/** Something the prompt runner asks the player to do. */
export type PromptRequest = { type: "seek"; to: number };

/** What a prompt runner call emitted. */
export interface PromptEvents {
  results: PromptResult[];
  requests: PromptRequest[];
}

export type { MarkerInput, PromptResult };
