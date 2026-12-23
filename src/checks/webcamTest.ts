// The webcam test page's logic: every check the webcam supports, run by the
// session's own checkers (createActionCheck, createPresenceMonitor) with the
// specs, thresholds and calibration a clip's prompt would get. Pure.
//
// A clip checks a prompt once, in its window. Here each action's checker runs
// all the time: when it passes, that is one detection, and a fresh checker
// takes over - at once for movements (nod, blink), for held actions once the
// viewer has let go for RELEASE_MS, so one long hold counts once.

import { cameraOf, type CameraId } from "../prompts/cameraPick.ts";
import { createActionCheck, isMovementAction } from "../prompts/actionCheck.ts";
import type { ActionCheck, ActionCheckOptions, ActionReading } from "../prompts/actionCheck.ts";
import { POSTURE } from "../prompts/posture.ts";
import { createPresenceMonitor } from "../prompts/presence.ts";
import type { PresenceState } from "../prompts/presence.ts";
import { promptSpecs } from "../prompts/specs.ts";
import { STROKE } from "../prompts/stroke.ts";
import { isToyAction, POSE, PROMPT_ACTIONS } from "../prompts/types.ts";
import type { CombineState, PromptSpec, ViewerAction, ViewerFrame } from "../prompts/types.ts";
import { needsViewerHands } from "./schedule.ts";
import { actionWords } from "./wording.ts";

export type WebcamGroup = "face" | "head" | "hands" | "stroke" | "body" | "yoga";

export const WEBCAM_GROUPS: readonly { id: WebcamGroup; label: string }[] = [
  { id: "face", label: "Eyes and mouth" },
  { id: "head", label: "Head" },
  { id: "hands", label: "Hands" },
  { id: "stroke", label: "Stroking" },
  { id: "body", label: "Body" },
  { id: "yoga", label: "Yoga" },
];

/** Every action needs a group: a new one doesn't compile until it has one. */
const GROUP_OF: Readonly<Record<ViewerAction, WebcamGroup>> = {
  eyes_closed: "face",
  eyes_open: "face",
  blink: "face",
  no_blink: "face",
  smile: "face",
  mouth_open: "face",
  mouth_closed: "face",
  kiss_screen: "face",
  nod: "head",
  shake_head: "head",
  head_down: "head",
  lean_in: "head",
  hand_raised: "hands",
  hand_to_mouth: "hands",
  sniff: "hands",
  slap_face: "hands",
  hand_on_throat: "hands",
  drink: "hands",
  fist: "hands",
  palms: "hands",
  salute: "hands",
  arms_up: "hands",
  hands_on_head: "hands",
  hands_together: "hands",
  hug_self: "hands",
  stroking: "stroke",
  hands_off: "stroke",
  still: "body",
  stand: "body",
  sit: "body",
  kneel: "body",
  kneel_sit: "body",
  all_fours: "body",
  bow: "body",
  lie_down: "body",
  turn_around: "body",
  cat: "yoga",
  cow: "yoga",
  puppy: "yoga",
  down_dog: "yoga",
  plank: "yoga",
  plow: "yoga",
  straddle: "yoga",
  straddle_up: "yoga",
  child: "yoga",
  forward_fold: "yoga",
  happy_baby: "yoga",
  savasana: "yoga",
  hastasana: "yoga",
  warrior: "yoga",
  tree: "yoga",
  cobra: "yoga",
  butterfly: "yoga",
  shoulder_stand: "yoga",
};

/** The actions the webcam judges, in PROMPT_ACTIONS order. */
export const WEBCAM_ACTIONS: readonly ViewerAction[] = PROMPT_ACTIONS.filter((a): a is ViewerAction => !isToyAction(a));

export const webcamGroupOf = (action: ViewerAction): WebcamGroup => GROUP_OF[action];

export const webcamActionsIn = (group: WebcamGroup): ViewerAction[] => WEBCAM_ACTIONS.filter((a) => GROUP_OF[a] === group);

/** The shown groups include a check that needs the hand model, as fist, sniff and slap_face prompts do in a session. */
export const groupsNeedHands = (groups: readonly WebcamGroup[]): boolean =>
  WEBCAM_ACTIONS.some((a) => needsViewerHands(a) && groups.includes(GROUP_OF[a]));

/** The spec a clip's marker for this action gets, with the default window. */
export function webcamTestSpec(action: ViewerAction): PromptSpec {
  const [spec] = promptSpecs([{ id: action, title: actionWords(action), seconds: 0, check: "action", action }]);
  return spec!;
}

/** a held action counts again once it was let go for this long (ms) */
export const RELEASE_MS = 500;
/** a movement shows as detected for this long (ms) */
export const MOVEMENT_SHOW_MS = 1500;
/** swing readings show their peak over this long (ms) */
export const PEAK_MS = 2000;
/** a result or hint shows once it lasted this long (ms), so one at its limit doesn't flicker */
export const SETTLE_MS = 400;
/** other readings show their mean over this long (ms) */
export const MEAN_MS = 600;
/** the stroke speed is the median over this long (ms), to the nearest SPEED_STEP */
export const SPEED_MS = 1500;
export const SPEED_STEP = 5;
/** face, body, hands, legs and feet count as found this long after they were last seen (ms) */
export const FOUND_MS = 500;
/** the analysis rate is measured over this long (ms) */
export const RATE_MS = 2000;

/**
 * - detected: a prompt would pass (a movement: it just did)
 * - holding: recognised, but not held long enough yet
 * - no: not recognised
 * - unknown: the camera can't tell; hint says what it needs to see
 */
export type WebcamCheckState = "detected" | "holding" | "no" | "unknown";

export interface WebcamCheckRow {
  action: ViewerAction;
  label: string;
  state: WebcamCheckState;
  /** detections since the start or the last reset */
  count: number;
  /** time of the last detection (the frames' clock) */
  lastAt?: number;
  readings: ActionReading[];
  hint?: string;
  /** with two cameras: the one it goes by */
  camera?: CameraId;
  /** decided by the 3D pose of both */
  combined?: boolean;
  /** holding: how long so far, and how long it takes (ms) */
  heldMs?: number;
  needMs?: number;
  /** slap_face: the cheek of the last detection, 0 on the left of the unmirrored picture */
  cheek?: 0 | 1;
  /** stroking: strokes per minute, steadied and rounded */
  strokesPerMin?: number;
}

/** What the camera sees at all, and how often it is analysed. */
export interface WebcamBasis {
  presence: PresenceState;
  face: boolean;
  /** a shoulder; the head alone is no body */
  body: boolean;
  /** hands found by the hand model, else wrists seen in the body pose */
  hands: number;
  /** legs seen from hip to knee, and feet (ankles), as clearly as the poses need them */
  legs: number;
  feet: number;
  /** the hand model runs */
  handModel: boolean;
  /** a picture is too dark */
  dark: boolean;
  /** frames per second of the first and the second camera; `rate` is the slower one */
  rates: [number | undefined, number | undefined];
  /** analysed frames per second; undefined before two frames or when they stopped */
  rate?: number;
}

export interface WebcamTester {
  push(frame: ViewerFrame): void;
  row(action: ViewerAction, nowMs: number): WebcamCheckRow;
  basis(nowMs: number): WebcamBasis;
  /** counts and last detections back to none, checkers fresh */
  reset(): void;
}

interface Entry {
  spec: PromptSpec;
  movement: boolean;
  check: ActionCheck;
  count: number;
  lastAt: number | undefined;
  /** slap_face: where */
  cheek: 0 | 1 | undefined;
  /** this checker's pass was counted */
  counted: boolean;
  /** first frame since the action was last recognised */
  awaySince: number | undefined;
  /** recent readings, for the peak or the mean */
  recent: { t: number; readings: ActionReading[] }[];
  /** recent stroke speeds */
  speeds: { t: number; perMin: number }[];
  /** what the row says, and what it would change to since when */
  shown: Verdict | undefined;
  next: { verdict: Verdict; since: number } | undefined;
}

interface Verdict {
  state: WebcamCheckState;
  hint: string | undefined;
}

/** frames per second, undefined without recent ones */
function rateOf(times: readonly number[], nowMs: number): number | undefined {
  const first = times[0];
  const newest = times[times.length - 1];
  if (first === undefined || newest === undefined || newest <= first || nowMs - newest > RATE_MS) return undefined;
  return ((times.length - 1) * 1000) / (newest - first);
}

type Pair = "hands" | "legs" | "feet";

const LEGS = [
  [POSE.leftHip, POSE.leftKnee],
  [POSE.rightHip, POSE.rightKnee],
] as const;

export function createWebcamTester(options: ActionCheckOptions = {}): WebcamTester {
  const fresh = (action: ViewerAction): Entry => {
    const spec = webcamTestSpec(action);
    return {
      spec,
      movement: isMovementAction(action),
      check: createActionCheck(spec, options),
      count: 0,
      lastAt: undefined,
      cheek: undefined,
      counted: false,
      awaySince: undefined,
      recent: [],
      speeds: [],
      shown: undefined,
      next: undefined,
    };
  };
  const all = (): Map<ViewerAction, Entry> => new Map(WEBCAM_ACTIONS.map((a) => [a, fresh(a)]));
  const presence = createPresenceMonitor();
  let entries = all();
  let last: ViewerFrame | undefined;
  /** frame times by camera */
  let times: [number[], number[]] = [[], []];
  let dark: [boolean, boolean] = [false, false];
  /** when each was last seen, and how many then */
  let found: { face?: number; body?: number } & Partial<Record<Pair, { t: number; n: number }>> = {};

  /** the most seen lately: one that flickers, or that only one camera sees, stays */
  function count(what: Pair, t: number, n: number): void {
    const was = found[what];
    if (n > 0 && (!was || n >= was.n || t - was.t > FOUND_MS)) found[what] = { t, n };
  }

  function step(e: Entry, f: ViewerFrame): void {
    e.check.push(f);
    const live = e.check.live();
    e.recent = e.recent.filter((p) => f.t - p.t <= PEAK_MS);
    if (live.readings.length > 0) e.recent.push({ t: f.t, readings: live.readings });
    e.speeds = e.speeds.filter((p) => f.t - p.t <= SPEED_MS);
    if (live.strokesPerMin !== undefined) e.speeds.push({ t: f.t, perMin: live.strokesPerMin });
    if (!e.counted && e.check.result().passed) {
      e.counted = true;
      e.count++;
      e.lastAt = f.t;
      e.cheek = live.cheek;
    }
    if (live.state === "in") e.awaySince = undefined;
    else e.awaySince ??= f.t;
    const released = e.awaySince !== undefined && f.t - e.awaySince >= RELEASE_MS;
    if ((e.counted && (e.movement || released)) || (live.spent && released)) {
      e.check = createActionCheck(e.spec, options);
      e.check.push(f);
      e.counted = false;
      e.awaySince = undefined;
    }
    settle(e, f.t, !!live.spent);
  }

  /** the row takes over a verdict once it lasted; a pass and a broken no_blink show at once */
  function settle(e: Entry, t: number, now: boolean): void {
    const live = e.check.live();
    const verdict: Verdict = { state: stateOf(e, live), hint: live.hint };
    if (e.shown && verdict.state === e.shown.state && verdict.hint === e.shown.hint) {
      e.next = undefined;
      return;
    }
    if (!e.next || e.next.verdict.state !== verdict.state || e.next.verdict.hint !== verdict.hint) e.next = { verdict, since: t };
    if (!e.shown || now || verdict.state === "detected" || t - e.next.since >= SETTLE_MS) {
      e.shown = verdict;
      e.next = undefined;
    }
  }

  function readingsOf(e: Entry): ActionReading[] {
    const newest = e.recent[e.recent.length - 1];
    if (!newest || !last || last.t - newest.t > SETTLE_MS) return [];
    return newest.readings.map((r) => {
      const values = e.recent
        .filter((p) => r.swing || newest.t - p.t <= MEAN_MS)
        .flatMap((p) => p.readings.filter((q) => q.label === r.label).map((q) => q.value));
      return { ...r, value: r.swing ? Math.max(...values) : values.reduce((a, b) => a + b, 0) / values.length };
    });
  }

  function stateOf(e: Entry, live: ReturnType<ActionCheck["live"]>): WebcamCheckState {
    if (e.movement) return live.state === "unknown" ? "unknown" : "no";
    // counted and not let go yet: a flicker doesn't end it, as in a session
    if (e.counted) return "detected";
    return live.state === "in" ? "holding" : live.state === "out" ? "no" : "unknown";
  }

  return {
    push(f) {
      last = f;
      presence.push(f);
      if (f.facePresent) found.face = f.t;
      const seen = (i: number) => (f.pose?.[i]?.visibility ?? 0) >= POSTURE.minVisibility;
      if (seen(POSE.leftShoulder) || seen(POSE.rightShoulder)) found.body = f.t;
      count("hands", f.t, f.hands?.length ?? [POSE.leftWrist, POSE.rightWrist].filter(seen).length);
      count("legs", f.t, LEGS.filter((leg) => leg.every(seen)).length);
      count("feet", f.t, [POSE.leftAnkle, POSE.rightAnkle].filter(seen).length);
      const cam = cameraOf(f);
      times[cam].push(f.t);
      times = [times[0].filter((t) => f.t - t <= RATE_MS), times[1].filter((t) => f.t - t <= RATE_MS)];
      dark[cam] = !!f.dark;
      for (const e of entries.values()) step(e, f);
    },
    row(action, nowMs) {
      const e = entries.get(action)!;
      const live = e.check.live();
      const moved = e.movement && e.lastAt !== undefined && nowMs - e.lastAt <= MOVEMENT_SHOW_MS;
      const state = moved ? "detected" : (e.shown?.state ?? "unknown");
      const readings = readingsOf(e);
      const row: WebcamCheckRow = { action, label: actionWords(action), state, count: e.count, readings };
      if (e.lastAt !== undefined) row.lastAt = e.lastAt;
      if (e.cheek !== undefined) row.cheek = e.cheek;
      if (live.camera !== undefined) row.camera = live.camera;
      if (live.combined) row.combined = true;
      if ((state === "detected" || state === "holding") && e.speeds.length > 0) {
        const sorted = e.speeds.map((p) => p.perMin).sort((a, b) => a - b);
        row.strokesPerMin = SPEED_STEP * Math.round(sorted[sorted.length >> 1]! / SPEED_STEP);
      }
      if (state !== "detected" && e.shown?.hint !== undefined) row.hint = e.shown.hint;
      if (state === "holding" && live.heldMs !== undefined && live.needMs !== undefined) {
        row.heldMs = Math.min(live.heldMs, live.needMs);
        row.needMs = live.needMs;
      }
      return row;
    },
    basis(nowMs) {
      const seen = (t: number | undefined) => t !== undefined && last !== undefined && last.t - t <= FOUND_MS;
      const many = (what: Pair) => (seen(found[what]?.t) ? found[what]!.n : 0);
      const b: WebcamBasis = {
        presence: presence.present(nowMs),
        face: seen(found.face),
        body: seen(found.body),
        hands: many("hands"),
        legs: many("legs"),
        feet: many("feet"),
        handModel: last?.hands !== undefined,
        dark: dark.some((d, i) => d && times[i]!.length > 0),
        rates: [rateOf(times[0], nowMs), rateOf(times[1], nowMs)],
      };
      const rates = b.rates.filter((r) => r !== undefined);
      if (rates.length > 0) b.rate = Math.min(...rates);
      return b;
    },
    reset() {
      entries = all();
    },
  };
}

// --- wording ------------------------------------------------------------------------

export const readingOk = (r: ActionReading): boolean => (r.bound === "min" ? r.value >= r.limit : r.value <= r.limit);

const UNITS: Readonly<Record<ActionReading["unit"], { scale: number; digits: number; suffix: string }>> = {
  score: { scale: 1, digits: 2, suffix: "" },
  deg: { scale: 1, digits: 0, suffix: "°" },
  frame: { scale: 100, digits: 1, suffix: "% of the picture" },
  body: { scale: 100 * STROKE.torsoUnit, digits: 0, suffix: "% of your torso" },
  reach: { scale: 1, digits: 1, suffix: "×" },
  count: { scale: 1, digits: 0, suffix: "" },
};

/**
 * "Smile 0.21" and "needs 0.25 or more". The value is rounded away from its
 * limit, so one that just misses never reads as if it reached it.
 */
export function readingText(r: ActionReading): { value: string; need: string } {
  const u = UNITS[r.unit];
  const k = 10 ** u.digits;
  const v = r.value * u.scale * k;
  // the epsilon keeps 0.29 * 100 = 28.999… at 29
  const rounded = (r.bound === "min" ? Math.floor(v + 1e-6) : Math.ceil(v - 1e-6)) / k;
  const num = (x: number) => (Object.is(x, -0) ? 0 : x).toFixed(u.digits);
  // the suffix' words once are enough
  const short = u.suffix.startsWith("%") ? "%" : u.suffix.startsWith(" ") ? "" : u.suffix;
  return {
    value: `${r.label} ${num(rounded)}${u.suffix}`,
    need: `needs ${num(r.limit * u.scale)}${short} or ${r.bound === "min" ? "more" : "less"}`,
  };
}

/** "Detected", "Hold it 0.6 of 1.5 s", "No", "Can't tell" */
export function webcamStateText(row: WebcamCheckRow): string {
  switch (row.state) {
    case "detected":
      return "Detected";
    case "holding":
      return row.needMs !== undefined ? `Hold it ${((row.heldMs ?? 0) / 1000).toFixed(1)} of ${(row.needMs / 1000).toFixed(1)} s` : "Hold it";
    case "unknown":
      return "Can't tell";
    default:
      return "No";
  }
}

/** how combining two cameras is going, and what to do about it */
export function combineText(state: CombineState | undefined): { text: string; ok: boolean; hint?: string } {
  switch (state) {
    case "combined":
      return { text: "combined", ok: true };
    case "same-side":
      return { text: "not used", ok: false, hint: "Both cameras see you from a similar side. Move Camera 2 further round, best straight to your side." };
    case "disagree":
      return { text: "not used", ok: false, hint: "The cameras don't agree on your pose right now. Each check goes by one camera until they do." };
    default:
      return { text: "looking for you", ok: false, hint: "Both cameras need to see your shoulders, arms and hips." };
  }
}

/** "3× · last 12 s ago", undefined without a detection */
export function webcamCountText(row: WebcamCheckRow, nowMs: number): string | undefined {
  if (row.count === 0 || row.lastAt === undefined) return undefined;
  const sec = Math.max(0, Math.floor((nowMs - row.lastAt) / 1000));
  const ago = sec < 2 ? "just now" : sec < 60 ? `last ${sec} s ago` : `last ${Math.floor(sec / 60)} min ago`;
  return `${row.count}× · ${ago}`;
}

/** analysis clearly slower than a session asks for during a prompt */
export const isSlowRate = (rate: number | undefined, wanted: number): boolean => rate !== undefined && rate < wanted * 0.7;
