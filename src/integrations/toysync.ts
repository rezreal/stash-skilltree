// Talking to the Toy Sync plugin (a separate stash plugin that drives toys -
// Lovense vibrators, DG-LAB Coyote e-stim - from the scene's funscript).
// Only window events, so it works whichever plugin loads first and does
// nothing when Toy Sync isn't installed:
//
//   "toysync:gain"   { source: "skilltree", gain: 0..1 | null }
//       during track clips: full on target, fading the further off; null
//       withdraws it when the clip ends. Toy Sync multiplies all gains.
//   "toysync:nudge"  { source: "skilltree", reason: "track" | "gaze" }
//       one short sharp cue (e-stim only, at the viewer's calibrated nudge
//       level). Toy Sync rate-limits nudges itself, whatever we send.
//   "toysync:edging" { source: "skilltree", allow: true | false | null }
//       release allowed (orgasm prompts) or denied (edge, no_orgasm
//       prompts) while such a window runs; null withdraws it. It only
//       matters in Toy Sync's edging scenes.
//
// And listens (createToySyncWatch) for its pressure sensor, as ToyEvents
// for the sensor prompts (prompts/toyCheck.ts):
//   "toysync:sensor"  { kind, pressure, at }    every reading -> sensor
//   "toysync:status"  { edging: { density, threshold } } -> density
//   "toysync:edge"    { at }                    an edge Toy Sync held -> edge
//   "toysync:orgasm"  { at, allowed }           -> orgasm
// window.stashToySync.status() gives the state before the first event.
//
// Pure helpers plus the dispatches, tested under node --test.

import type { ToyEvent } from "../prompts/types.ts";

export const GAIN_EVENT = "toysync:gain";
export const NUDGE_EVENT = "toysync:nudge";
export const EDGING_EVENT = "toysync:edging";
export const SENSOR_EVENT = "toysync:sensor";
export const STATUS_EVENT = "toysync:status";
export const EDGE_EVENT = "toysync:edge";
export const ORGASM_EVENT = "toysync:orgasm";
export const SOURCE = "skilltree";

export type NudgeReason = "track" | "gaze";

/** gain steps: a new value is only sent when it moves a whole step */
export const GAIN_STEP = 0.05;

/**
 * Gain from the match glow's mismatch (0 on target .. 1 fully off): 1 on
 * target, falling to 0 when fully off. Undefined (nothing to judge: no
 * sensor reading, rest, an unscored section) leaves the toy on the script
 * alone (gain 1).
 */
export function gainFromMismatch(mismatch: number | undefined): number {
  if (mismatch === undefined || !Number.isFinite(mismatch)) return 1;
  const g = 1 - Math.min(1, Math.max(0, mismatch));
  return Math.round(g / GAIN_STEP) * GAIN_STEP;
}

/** the track counts as "far off" for a nudge from this mismatch on (deep in the red) */
export const TRACK_NUDGE_MISMATCH = 0.6;

export interface EventTargetLike {
  dispatchEvent(event: Event): boolean;
}

function dispatch(type: string, detail: unknown, target: EventTargetLike | undefined): void {
  if (!target || typeof target.dispatchEvent !== "function" || typeof CustomEvent !== "function") return;
  target.dispatchEvent(new CustomEvent(type, { detail }));
}

/** sends our gain (null = stop gating) to Toy Sync, if it listens */
export function sendToyGain(gain: number | null, target: EventTargetLike | undefined = globalThis as unknown as EventTargetLike): void {
  dispatch(GAIN_EVENT, { source: SOURCE, gain }, target);
}

/** asks Toy Sync for one nudge */
export function sendToyNudge(reason: NudgeReason, target: EventTargetLike | undefined = globalThis as unknown as EventTargetLike): void {
  dispatch(NUDGE_EVENT, { source: SOURCE, reason }, target);
}

/** a BOOLEAN plugin setting that is on unless explicitly turned off */
export function onUnlessOff(setting: unknown): boolean {
  return !(setting === false || setting === "false" || setting === 0 || setting === "0");
}

/**
 * When to nudge for a condition that lasts: once it has held for `afterMs`,
 * then again every `repeatMs` while it still holds; it starts over once the
 * condition ends.
 */
export interface NudgeTimer {
  /** feed the condition at a time; true = send a nudge now */
  update(off: boolean, nowMs: number): boolean;
  reset(): void;
}

export const NUDGE_AFTER_MS = 1000;
export const NUDGE_REPEAT_MS = 5000;

export function createNudgeTimer(afterMs = NUDGE_AFTER_MS, repeatMs = NUDGE_REPEAT_MS): NudgeTimer {
  let since: number | undefined;
  let last: number | undefined;
  return {
    update(off, nowMs) {
      if (!off) {
        since = undefined;
        last = undefined;
        return false;
      }
      if (since === undefined) since = nowMs;
      if (nowMs - since < afterMs) return false;
      if (last !== undefined && nowMs - last < repeatMs) return false;
      last = nowMs;
      return true;
    },
    reset() {
      since = undefined;
      last = undefined;
    },
  };
}

export interface GazeNudgeInput {
  /** the leading gaze prompt's verdict, when one runs: "off" is evidence of not following */
  prompt?: { state: string } | undefined;
  /** the session's attention reading */
  reading: { attending: boolean; source: "gaze" | "fallback"; trackerDown: boolean; background?: boolean };
}

/**
 * The gaze isn't followed, on real evidence: a gaze prompt reports "off"
 * (eyes open during eyes_closed, not on the target region), or the eye
 * tracker sees the viewer looking away from the video. Never on the
 * focus/activity fallback, never without evidence, and not while the window
 * is in the background (the session pauses for that anyway).
 */
export function gazeNotFollowed(input: GazeNudgeInput): boolean {
  if (input.reading.background) return false;
  if (input.prompt) return input.prompt.state === "off";
  return input.reading.source === "gaze" && !input.reading.trackerDown && !input.reading.attending;
}

/** allows (true) or denies (false) release in Toy Sync's edging; null withdraws ours */
export function sendRelease(allow: boolean | null, target: EventTargetLike | undefined = globalThis as unknown as EventTargetLike): void {
  dispatch(EDGING_EVENT, { source: SOURCE, allow }, target);
}

// --- listening to the sensor ---------------------------------------------------------

/** a sensor reading older than this: the sensor counts as gone (the Civet reads every 100 ms) */
export const SENSOR_STALE_MS = 1500;

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === "object" && v !== null;
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** A Toy Sync window event as a ToyEvent; undefined when it carries nothing for us. `now` stands in for a missing `at`. */
export function toyEventFrom(type: string, detail: unknown, now: number): ToyEvent | undefined {
  if (!isRec(detail)) return undefined;
  const t = num(detail.at) ?? now;
  switch (type) {
    case SENSOR_EVENT:
      return num(detail.pressure) !== undefined ? { type: "sensor", t } : undefined;
    case STATUS_EVENT: {
      const e = detail.edging;
      if (!isRec(e)) return undefined;
      const density = num(e.density);
      const threshold = num(e.threshold);
      return density !== undefined && threshold !== undefined && threshold > 0 ? { type: "density", t: now, density, threshold } : undefined;
    }
    case EDGE_EVENT:
      return { type: "edge", t };
    case ORGASM_EVENT:
      return { type: "orgasm", t, allowed: detail.allowed === true };
    default:
      return undefined;
  }
}

/** A Toy Sync status has a connected input device with a reading (toysync:status, stashToySync.status()). */
export function statusHasSensor(status: unknown): boolean {
  if (!isRec(status) || !Array.isArray(status.devices)) return false;
  return status.devices.some((d) => {
    if (!isRec(d) || !isRec(d.status)) return false;
    const st = d.status;
    return st.connection === "connected" && isRec(st.sensor) && num(st.sensor.pressure) !== undefined;
  });
}

export interface EventSourceLike {
  addEventListener(type: string, cb: (e: Event) => void): void;
  removeEventListener(type: string, cb: (e: Event) => void): void;
}

export interface ToySyncWatch {
  /** every sensor event, as it arrives; returns the unsubscribe */
  subscribe(cb: (e: ToyEvent) => void): () => void;
  /** a reading arrived within SENSOR_STALE_MS of `now` (or Toy Sync's status says one is there) */
  live(now: number): boolean;
  dispose(): void;
}

/**
 * Listens for Toy Sync's sensor on `target` (default window). `api` is
 * window.stashToySync when present: its status() tells whether a sensor
 * reads before the first event arrives.
 */
export function createToySyncWatch(opts?: {
  target?: EventSourceLike;
  api?: { status?: () => unknown };
  now?: () => number;
}): ToySyncWatch {
  const g = globalThis as unknown as { stashToySync?: { status?: () => unknown }; performance?: { now(): number } };
  const target = opts?.target ?? (globalThis as unknown as EventSourceLike);
  const now = opts?.now ?? (() => g.performance?.now() ?? Date.now());
  const api = opts?.api ?? g.stashToySync;
  const subs = new Set<(e: ToyEvent) => void>();
  let lastReading: number | undefined;
  let statusSays = false;
  try {
    statusSays = statusHasSensor(api?.status?.());
  } catch {
    statusSays = false;
  }
  const types = [SENSOR_EVENT, STATUS_EVENT, EDGE_EVENT, ORGASM_EVENT];
  const on = (ev: Event): void => {
    const detail = (ev as CustomEvent).detail;
    if (ev.type === STATUS_EVENT) statusSays = statusHasSensor(detail);
    const e = toyEventFrom(ev.type, detail, now());
    if (!e) return;
    if (e.type === "sensor") lastReading = Math.max(lastReading ?? -Infinity, now());
    for (const cb of subs) {
      try {
        cb(e);
      } catch (err) {
        console.error("[skilltree] Toy Sync event handler failed", err);
      }
    }
  };
  if (typeof target?.addEventListener === "function") for (const t of types) target.addEventListener(t, on);
  return {
    subscribe(cb) {
      subs.add(cb);
      return () => subs.delete(cb);
    },
    live(t) {
      if (lastReading !== undefined) return t - lastReading <= SENSOR_STALE_MS;
      return statusSays;
    },
    dispose() {
      subs.clear();
      if (typeof target?.removeEventListener === "function") for (const t of types) target.removeEventListener(t, on);
    },
  };
}
