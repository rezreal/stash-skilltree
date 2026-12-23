// How the live checks (src/checks: webcam presence, prompt checks) and the
// track rule (src/player/useTrack.ts) plug into the session on stash's scene
// player. Pure decisions, tested under node --test; StashSession.tsx does
// the React side.
//
// - Camera: with the webcamRequired setting the CameraGate runs before the
//   session (playback held) and presence runs for the whole session. Without
//   it there is no gate: presence starts silently when the site already has
//   camera permission (never a browser prompt mid-clip), otherwise the
//   session runs without presence and webcam action prompts aren't checked.
//   In a VR headset's browser there is no camera facing the viewer: no gate
//   and no presence, whatever the setting says.
// - Microphone: a clip with repeat prompts gets the mic gate (after the
//   camera gate) whenever speech recognition is on; there is no way past it
//   without the mic other than switching speech recognition off.
// - Attention per tick = present AND (gaze or the focus/activity stand-in).
//   While a gaze prompt's window is active the prompt REPLACES the gaze
//   part (PLAN: prompts): attending = following the prompt (gaze inside the
//   target region; eyes_closed: eyes closed per the tracker / webcam
//   evidence), with no evidence counting as attending. The session's usual
//   grace -> pause -> resume -> abort machinery runs on that value, so
//   "close your eyes" pauses the clip while the eyes are open and resumes
//   it when they close again (no gaze on the video needed). Presence still
//   ANDs in. The prompt itself is scored by the prompts rule.
// - A "close your eyes" action lifts the gaze part altogether
//   (eyesClosedLift): closed eyes look at nothing, and the tracker can't
//   tell them from a viewer it lost. The action itself is scored by the
//   webcam; presence still ANDs in.
// - While a spiral runs (Spiral Visualizer, src/integrations/spiralviz.ts)
//   the reading itself is judged against the spiral's centre instead of the
//   whole video (reading.centre), with the same grace and pause.
// - Track: the latest overall score is reported to the session while the
//   track is scored (calibrated sensor, readings arrived); without a sensor
//   nothing is reported and the track rule stays unscored.
import { attentionWithPresence } from "../checks/adjust.ts";
import { isSpeechCheck } from "../checks/schedule.ts";
import { combineAttention, presencePauseText, presenceReasonText } from "../checks/attention.ts";
import { promptAttentionText } from "../checks/wording.ts";
import type { MarkerInput } from "../core/types.ts";
import type { PendingPrompt } from "../play/outlook.ts";
import { activeAt, promptSpecs } from "../prompts/specs.ts";
import type { PromptProgress, PromptSpec } from "../prompts/types.ts";
import { graceText, pauseReasonText, SPIRAL_CENTRE_TEXT, type AttentionReading, type PauseText } from "../player/gazeView.ts";

/** PresenceInfo or anything shaped like it */
export type PresenceLike = { present: boolean; reason: string };

/** The camera's permission as CameraGate's useCameraPermission sees it. */
export type CameraPermission = "granted" | "denied" | "prompt" | "unknown";

/**
 * The webcamRequired setting as it applies here: never in a VR headset's own
 * browser, which has no camera facing the viewer (checks/headset.ts).
 */
export function webcamRequiredHere(setting: boolean, headset: boolean): boolean {
  return setting && !headset;
}

/** The camera gate stands before the session: required and not passed yet. */
export function needsCameraGate(required: boolean, gatePassed: boolean): boolean {
  return required && !gatePassed;
}

/**
 * The clip has repeat prompts that will be checked (prompts and speech
 * recognition on): the mic gate asks for the microphone before it starts,
 * so the browser never prompts mid-clip and a missing mic can't quietly
 * drop the prompts.
 */
export function clipNeedsMic(
  markers: readonly MarkerInput[],
  settings: { promptsEnabled: boolean; speechEnabled: boolean },
): boolean {
  if (!settings.promptsEnabled || !settings.speechEnabled) return false;
  return promptSpecs([...markers]).some((s) => isSpeechCheck(s.check));
}

/**
 * Presence (the shared webcam) runs while the session does: always when the
 * webcam is required (the gate turned it on), otherwise only when camera
 * permission is already granted, so the browser never prompts mid-clip.
 * Never in a VR headset (no camera faces the viewer).
 */
export function presenceWanted(input: {
  required: boolean;
  permission: CameraPermission;
  finished: boolean;
  headset?: boolean;
}): boolean {
  if (input.finished || input.headset) return false;
  return input.required || input.permission === "granted";
}

/** PromptAttention (usePromptChecks.promptAttention) or anything shaped like it */
export type PromptAttentionLike = { attending: boolean; reason: string; spec: Pick<PromptSpec, "target"> };

/**
 * While a "close your eyes" action runs, the gaze asks for nothing: a verdict
 * that always attends, used in place of the gaze prompt's. Undefined when no
 * such action is active, or a gaze or eyes_open prompt that started later
 * wants the eyes open again. Without a camera too: the clip still asks for it.
 */
export function eyesClosedLift(specs: readonly PromptSpec[], videoTime: number | undefined): (PromptAttentionLike & { state: "unknown" }) | undefined {
  if (videoTime === undefined) return undefined;
  const active = activeAt([...specs], videoTime);
  const closed = active.filter((s) => s.check === "action" && s.action === "eyes_closed");
  if (closed.length === 0) return undefined;
  const start = Math.max(...closed.map((s) => s.start));
  if (active.some((s) => s.start > start && (s.check === "gaze" || s.action === "eyes_open"))) return undefined;
  return { attending: true, state: "unknown", reason: "eyes may be closed", spec: { target: "eyes_closed" } };
}

/**
 * The tick's attention verdict: the reading (gaze or stand-in) AND presence.
 * During an active gaze prompt (prompt defined) the prompt's verdict
 * replaces the reading.
 */
export function sessionAttending(
  reading: AttentionReading,
  presence: PresenceLike | undefined,
  opts: { required: boolean; prompt?: PromptAttentionLike | undefined },
): boolean {
  // a hidden or covered window never counts - except with the eyes closed
  if (reading.background && opts.prompt?.spec.target !== "eyes_closed") return false;
  if (opts.prompt) {
    return combineAttention({ attending: opts.prompt.attending, reason: opts.prompt.reason }, presence, opts.required).attending;
  }
  return attentionWithPresence(reading, presence, opts.required).attending;
}

/**
 * sessionAttending as useSkilltreeSession's adjustAttention, reading its
 * inputs on every tick (the session's nowMs is Date.now(); prompt and
 * presence run on performance.now(), so get() reads them itself).
 */
export function sessionAdjuster(
  get: () => { presence: PresenceLike | undefined; required: boolean; prompt?: PromptAttentionLike | undefined },
): (reading: AttentionReading, nowMs: number) => boolean {
  return (reading) => {
    const { presence, ...opts } = get();
    return sessionAttending(reading, presence, opts);
  };
}

export interface AttentionTexts {
  /** the inattention overlay / callout title */
  pause: PauseText;
  /** the banner and callout during the grace period */
  grace: string;
  /** what to do, short: the callout detail while paused ("Look back at the video") */
  back: string;
  /** presence (not gaze) is why attention fails */
  byPresence: boolean;
  /** attention fails because an off_screen prompt isn't followed: the viewer should look away, not back */
  lookAway: boolean;
}

const capitalize = (s: string) => (s ? s[0]!.toUpperCase() + s.slice(1) : s);

const BACK = "Look back at the video";

/**
 * Why attention fails, in words: presence when it is the reason (absent
 * viewer; a stalled / off camera only when the webcam is required), else
 * the active gaze prompt ("Your eyes are open – close them to continue",
 * "Look at their eyes to continue"), else the gaze reasons.
 */
export function attentionTexts(
  reading: AttentionReading,
  presence: PresenceLike | undefined,
  required: boolean,
  prompt?: PromptAttentionLike,
): AttentionTexts {
  const p = presencePauseText(presence, required);
  if (p) {
    const grace = presence ? capitalize(presenceReasonText(presence.reason)) : "Camera off";
    return { pause: p, grace, back: BACK, byPresence: true, lookAway: false };
  }
  if (reading.background && prompt?.spec.target !== "eyes_closed") {
    return { pause: pauseReasonText(reading), grace: graceText(reading), back: "Bring the window to the front", byPresence: false, lookAway: false };
  }
  if (prompt) {
    const t = promptAttentionText(prompt.spec);
    return { pause: t.pause, grace: t.grace, back: t.back, byPresence: false, lookAway: prompt.spec.target === "off_screen" };
  }
  return { pause: pauseReasonText(reading), grace: graceText(reading), back: reading.centre ? SPIRAL_CENTRE_TEXT : BACK, byPresence: false, lookAway: false };
}

/**
 * The gaze callout's two lines, while paused (abortIn: the formatted
 * countdown) or in grace (abortIn undefined). "Look away" uses the short
 * instruction as its title: the pause title doesn't fit the box, and without
 * an arrow the words are the only cue.
 */
export function calloutText(texts: AttentionTexts, abortIn?: string): { title: string; detail: string } {
  if (abortIn === undefined) {
    return {
      title: texts.grace,
      detail: texts.lookAway ? "The clip pauses if you keep looking." : "The clip pauses if you stay away.",
    };
  }
  if (texts.lookAway) return { title: texts.back, detail: `Paused · aborts in ${abortIn}` };
  return { title: texts.pause.title, detail: `${texts.back} · aborts in ${abortIn}` };
}

/**
 * The runner's prompts without a final result, for the session's outlook.
 * Open: answered right now, waiting for its replay, or rewound for its second
 * try and about to start again. `uncheckable` as in usePromptChecks.
 */
export function pendingPrompts(
  progress: readonly PromptProgress[],
  uncheckable: (spec: PromptSpec) => string | undefined,
): PendingPrompt[] {
  const out: PendingPrompt[] = [];
  for (const p of progress) {
    if (p.phase === "passed" || p.phase === "failed") continue;
    out.push({
      markerId: p.spec.markerId,
      start: p.spec.start,
      open: p.phase !== "upcoming" || p.replays > 0,
      checkable: uncheckable(p.spec) === undefined,
      ...(p.replayTo !== undefined ? { replayTo: p.replayTo } : {}),
    });
  }
  return out;
}

/** What the score feed needs of useTrackSession's TrackHandle. */
export interface ScoredTrack {
  scored(): boolean;
  score(): { overall?: number };
}

/** how often the live track score is reported to the session (ms) */
export const TRACK_REPORT_MS = 1000;

/**
 * The track score to report now, or undefined: nothing while the track
 * isn't scored (no calibration, no sensor readings) or has no scored
 * section yet, and nothing when it equals the last reported score.
 */
export function trackScoreToReport(track: ScoredTrack | undefined, last: number | undefined): number | undefined {
  if (!track || !track.scored()) return undefined;
  const overall = track.score().overall;
  if (overall === undefined || !Number.isFinite(overall)) return undefined;
  if (last !== undefined && Math.abs(overall - last) < 1e-9) return undefined;
  return overall;
}
