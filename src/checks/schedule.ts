// When the expensive checks run, which prompts can be checked at all, and
// which runner results reach the session. Pure.
//
// - The microphone is open only from `leadSec` before a repeat window until
//   it ends; video analysis runs only from `leadSec` before a gaze window
//   (whose target needs the person) until it ends; the webcam runs at the
//   action rate around action windows. Windows already passed or failed
//   don't count.
// - A prompt whose sensor is unavailable (mic denied, analysis failed, no
//   camera, no eye tracker) can't be checked: its result is not reported,
//   so it neither passes nor fails the clip.
// - Gaze target eyes_closed needs no region and no video analysis: it is
//   checked by the eye tracker OR the webcam (either is enough), uses the
//   webcam frames and raises the webcam to the action rate like an action.
// - In a VR headset with WebXR hand tracking running (availability xrHands)
//   action prompts are judged from the XR frames instead of the webcam;
//   actions XR can't judge (eyes, mouth, still, kneel, stand, lie_down, the
//   yoga poses; see xrBody.ts) are then not checkable, whatever the camera.
// - Toy Sync's sensor actions (edge, no_orgasm, orgasm; toyCheck.ts) need a
//   live sensor reading (availability toy), not the camera; edge uses the
//   webcam (or XR) for hands off when there is one. While such a window is
//   active the session tells Toy Sync whether release is allowed
//   (releaseFor): orgasm allows it, edge and no_orgasm deny it.

import type { Id } from "../core/types.ts";
import type { PersonParts, ViewerNeeds } from "../perception/vision.ts";
import { modelsFor } from "../prompts/cameraPick.ts";
import { xrCanJudge } from "../prompts/xrBody.ts";
import { isToyAction } from "../prompts/types.ts";
import type { GazeTarget, PromptAction, PromptEvents, PromptPhase, PromptSpec } from "../prompts/types.ts";

export const DEFAULT_LEAD_SEC = 1;

/** Gaze targets located without analysing the video. */
const NO_PERSON_TARGETS: readonly GazeTarget[] = ["screen_center", "off_screen", "feet_floor", "eyes_closed"];
/** feet_floor has a person-free fallback but is better with the pose */
const PERSON_HELPS: readonly GazeTarget[] = ["feet_floor"];

/** The target can only be located on the analysed video frame. */
export function needsPerson(target: GazeTarget | undefined): boolean {
  return target !== undefined && !NO_PERSON_TARGETS.includes(target);
}

/** The target benefits from analysis (needs it, or is better with it). */
export function wantsAnalysis(target: GazeTarget | undefined): boolean {
  return target !== undefined && (needsPerson(target) || PERSON_HELPS.includes(target));
}

/** The action is judged from Toy Sync's sensor alone (no_orgasm, orgasm; edge also uses the webcam). */
export function sensorOnly(spec: Pick<PromptSpec, "check" | "action">): boolean {
  return spec.check === "action" && (spec.action === "no_orgasm" || spec.action === "orgasm");
}

/** The spec uses the webcam frames: actions (not the sensor-only ones), and the gaze target eyes_closed. */
export function usesWebcam(spec: Pick<PromptSpec, "check" | "target"> & { action?: PromptSpec["action"] }): boolean {
  return (spec.check === "action" && !sensorOnly(spec)) || (spec.check === "gaze" && spec.target === "eyes_closed");
}

const HAND_MODEL: readonly PromptAction[] = ["fist", "sniff", "slap_face", "hand_on_throat", "stroking", "edge"];

/** The action is judged from the viewer's hand landmarks (ViewerSession.setHands). */
export function needsViewerHands(action: PromptSpec["action"]): boolean {
  return action !== undefined && HAND_MODEL.includes(action);
}

/** The MediaPipe models a set of targets needs (pose always: it finds the person). */
export function personPartsFor(targets: Iterable<GazeTarget | undefined>): PersonParts {
  const parts: PersonParts = { pose: false, face: false, hands: false };
  for (const t of targets) {
    if (!wantsAnalysis(t)) continue;
    parts.pose = true;
    if (t === "eyes" || t === "face" || t === "mouth") parts.face = true;
    if (t === "hands") parts.hands = true;
  }
  return parts;
}

// --- which specs run --------------------------------------------------------------

/** checks the microphone and speech recognition judge */
export const isSpeechCheck = (check: PromptSpec["check"]): boolean => check === "repeat" || check === "say" || check === "answer";

export interface SkippedSpec {
  spec: PromptSpec;
  why: string;
}

export interface SpecSelection {
  specs: PromptSpec[];
  skipped: SkippedSpec[];
}

/**
 * Specs the settings allow: repeat needs speechEnabled, gaze targets that
 * need the person need videoAnalysis. Spend is never run here. Skipped specs
 * are never checked nor reported.
 */
export function selectSpecs(
  specs: readonly PromptSpec[],
  settings: { speechEnabled: boolean; videoAnalysis: boolean },
): SpecSelection {
  const out: SpecSelection = { specs: [], skipped: [] };
  for (const spec of specs) {
    if (spec.check === "spend") continue;
    if (isSpeechCheck(spec.check) && !settings.speechEnabled) {
      out.skipped.push({ spec, why: "speech recognition is off" });
    } else if (spec.check === "gaze" && needsPerson(spec.target) && !settings.videoAnalysis) {
      out.skipped.push({ spec, why: "video analysis is off" });
    } else out.specs.push(spec);
  }
  return out;
}

// --- availability -----------------------------------------------------------------

export interface SensorAvailability {
  /** speech can be recognized (model loaded, mic not failed) */
  speech: boolean;
  /** video analysis works (models loaded, not failed) */
  vision: boolean;
  /** the webcam runs */
  camera: boolean;
  /** an eye tracker (or the mouse stand-in) is connected */
  tracker: boolean;
  /** a WebXR session tracks hands (xrViewer.ts): action prompts use it instead of the webcam */
  xrHands?: boolean;
  /** Toy Sync's pressure sensor reads (edge, no_orgasm, orgasm) */
  toy?: boolean;
}

export const NOT_IN_VR = "not checkable with VR hand tracking";


/** Why `spec` can't be checked now, or undefined when it can. */
export function uncheckableReason(spec: PromptSpec, a: SensorAvailability): string | undefined {
  switch (spec.check) {
    case "repeat":
    case "say":
    case "answer":
      return a.speech ? undefined : "no microphone / speech recognition";
    case "gaze":
      // eyes_closed: the tracker (presence without gaze) or the webcam (blinks)
      if (spec.target === "eyes_closed") return a.tracker || a.camera ? undefined : "no eye tracker or camera";
      if (!a.tracker) return "no eye tracker connected";
      if (needsPerson(spec.target) && !a.vision) return "video analysis unavailable";
      return undefined;
    case "action":
      // edge's hands-off part is judged when the camera or XR can, and skipped when not
      if (isToyAction(spec.action)) return a.toy ? undefined : "no Toy Sync sensor";
      if (a.xrHands) return xrCanJudge(spec.action) ? undefined : NOT_IN_VR;
      return a.camera ? undefined : "camera off";
    default:
      return "not checked here";
  }
}

/**
 * Drops results of prompts that can't be checked, and seek requests that
 * only serve such prompts' replays. `newlyReplaying` = specs that went to
 * "replaying" in this runner call (their seek is to start - leadSec).
 */
export function filterPromptEvents(
  events: PromptEvents,
  specs: ReadonlyMap<Id, PromptSpec>,
  newlyReplaying: readonly PromptSpec[],
  blocked: (spec: PromptSpec) => boolean,
  leadSec: number = DEFAULT_LEAD_SEC,
): PromptEvents {
  const results = events.results.filter((r) => {
    const spec = specs.get(r.markerId);
    return spec === undefined || !blocked(spec);
  });
  if (events.requests.length === 0 || newlyReplaying.length === 0) return { results, requests: events.requests };
  const wanted = newlyReplaying.filter((s) => !blocked(s));
  if (wanted.length === 0) return { results, requests: [] };
  if (wanted.length === newlyReplaying.length) return { results, requests: events.requests };
  const to = Math.min(...wanted.map((s) => Math.max(0, s.start - leadSec)));
  return { results, requests: [{ type: "seek", to }] };
}

/** Specs whose phase changed to "replaying" between two snapshots. */
export function newlyReplaying(
  before: ReadonlyMap<Id, PromptPhase>,
  after: readonly { spec: PromptSpec; phase: PromptPhase }[],
): PromptSpec[] {
  return after.filter((p) => p.phase === "replaying" && before.get(p.spec.markerId) !== "replaying").map((p) => p.spec);
}

// --- scheduling ---------------------------------------------------------------------

export interface ScheduleEntry {
  spec: PromptSpec;
  phase: PromptPhase;
}

export interface CheckSchedule {
  /** the microphone should be open */
  mic: boolean;
  /** the video should be analysed this tick */
  analysis: boolean;
  /** models to run when analysing */
  parts: PersonParts;
  /** the webcam should run at the action rate (action or eyes_closed gaze windows) */
  actionRate: boolean;
  /** the webcam analysis should track the viewer's hands (fist, sniff, slap_face, hand_on_throat, ... windows) */
  viewerHands: boolean;
  /** the webcam models those windows need, together; undefined without one */
  viewerNeeds: ViewerNeeds | undefined;
  /**
   * what to tell Toy Sync about release while sensor windows are active:
   * true (an orgasm window), false (edge / no_orgasm), undefined (none: withdraw)
   */
  release: boolean | undefined;
  /** a gaze window is active (its prompt replaces the attention target meanwhile) */
  gazeActive: boolean;
  /** specs in phase "active" */
  active: PromptSpec[];
}

const PENDING: readonly PromptPhase[] = ["upcoming", "active", "replaying"];

/** Inside [start - lead, end) of a window that is not decided yet. */
export function isNear(e: ScheduleEntry, videoTime: number, leadSec: number): boolean {
  return PENDING.includes(e.phase) && videoTime >= e.spec.start - leadSec && videoTime < e.spec.end;
}

export function scheduleChecks(
  entries: readonly ScheduleEntry[],
  videoTime: number,
  opts?: { leadSec?: number },
): CheckSchedule {
  const lead = opts?.leadSec ?? DEFAULT_LEAD_SEC;
  const out: CheckSchedule = {
    mic: false,
    analysis: false,
    parts: { pose: false, face: false, hands: false },
    actionRate: false,
    viewerHands: false,
    viewerNeeds: undefined,
    release: undefined,
    gazeActive: false,
    active: [],
  };
  if (!Number.isFinite(videoTime)) return out;
  const targets: GazeTarget[] = [];
  const need = (n: ViewerNeeds): void => {
    out.actionRate = true;
    out.viewerNeeds = { face: n.face || !!out.viewerNeeds?.face, pose: n.pose || !!out.viewerNeeds?.pose };
  };
  for (const e of entries) {
    if (e.phase === "active") out.active.push(e.spec);
    if (!isNear(e, videoTime, lead)) continue;
    switch (e.spec.check) {
      case "repeat":
      case "say":
      case "answer":
        out.mic = true;
        break;
      case "gaze":
        if (e.phase === "active") out.gazeActive = true;
        if (wantsAnalysis(e.spec.target)) targets.push(e.spec.target!);
        if (usesWebcam(e.spec)) need({ face: true, pose: false }); // eyes_closed
        break;
      case "action":
        if (usesWebcam(e.spec)) need(modelsFor(e.spec.action));
        if (needsViewerHands(e.spec.action)) out.viewerHands = true;
        break;
      default:
        break;
    }
  }
  out.release = releaseFor(out.active);
  if (targets.length > 0) {
    out.analysis = true;
    out.parts = personPartsFor(targets);
  }
  return out;
}

/**
 * Release in Toy Sync for the active specs: an orgasm window allows it (it
 * wins: the clip asks for it now), edge and no_orgasm deny it, none says
 * nothing (undefined: withdraw what was said).
 */
export function releaseFor(active: readonly Pick<PromptSpec, "check" | "action">[]): boolean | undefined {
  let release: boolean | undefined;
  for (const s of active) {
    if (s.check !== "action") continue;
    if (s.action === "orgasm") return true;
    if (s.action === "edge" || s.action === "no_orgasm") release = false;
  }
  return release;
}
