// How a running session is doing: how much room each rule has left, which one
// is closest to failing, and whether passing has become impossible. Pure; the
// session hook asks on every tick (about 4 times a second).
//
// "Failed" means certain: no way of watching the rest can still pass
// evaluateRules. Every doubt counts in the viewer's favour:
// - Attention: everything from here to the end may still be attended, and so
//   may everything from the earliest point a prompt's replay can seek back to
//   (rewatched time that was missed counts). Without a known duration the
//   needed seconds aren't known either, so it never fails early.
// - Prompts: every prompt without a final result may still pass, also those
//   that can't be checked right now. That is the best case: a prompt that ends
//   up not checkable isn't reported, which leaves the share lower than a pass.
//   The room shown to the viewer counts only prompts that can be checked now.
// - Track: the score can recover to the end, so it only warns.
// - Exposure: adds up over visits, so there is nothing to lose.
// - Loops (exposure without attention or track) never fail early whatever
//   their prompts say: stopping one saves its minutes, failing it wouldn't.

import type { Id } from "../core/types.ts";
import { effectiveDuration, intervalsLength, addInterval, reachableFraction } from "./session.ts";
import type { AbortReason, RuleName, SessionState } from "./types.ts";

/** A prompt without a final result yet. */
export interface PendingPrompt {
  markerId: Id;
  /** window start, video seconds */
  start: number;
  /** being answered or replayed right now */
  open: boolean;
  /** its sensor works right now; otherwise it wouldn't be scored */
  checkable: boolean;
  /** can't be missed: the clip waits for it (mail drafts) */
  sure?: boolean;
  /** video second a miss would seek back to; undefined: a miss is final */
  replayTo?: number;
}

export interface OutlookContext {
  pending: readonly PendingPrompt[];
  /** the player's duration, if known: prompts from there on never come up */
  durationSec?: number;
  /** an exposure loop: its minutes are saved when it is stopped */
  loop?: boolean;
}

export type OutlookLevel = "ok" | "close" | "danger";

export interface Outlook {
  level: OutlookLevel;
  /** the rule closest to failing; undefined while all is well */
  rule?: RuleName;
  /** the rule and the room left, in plain words */
  text: string;
  /** passing is impossible, and why */
  failed?: AbortReason;
}

const EPS = 1e-9;
/** attention warns once half of the time that may be missed is gone, at the latest at this many seconds */
export const ATTENTION_CLOSE_SEC = 60;
/** about to fail: this many seconds, a handful of lapses (each costs up to the grace period) */
export const ATTENTION_DANGER_SEC = 10;
/** without a duration the share so far says nothing before this much was played */
export const UNKNOWN_DURATION_MIN_SEC = 60;
/** track: warns from this far above the threshold */
export const TRACK_CLOSE_MARGIN = 0.05;
/** track: below the threshold with less than this share of the clip left */
export const TRACK_DANGER_LEFT = 0.25;

export const ON_TRACK: Outlook = { level: "ok", text: "On track" };

/** a rule's outlook plus the share of its room that is left, to compare rules */
type RuleOutlook = Outlook & { left: number };

const percent = (v: number): string => `${Math.round(v * 100)}%`;

// --- attention ------------------------------------------------------------------

/**
 * The best attended share when the video may still go back to `from` (seconds)
 * and be attended from there to the end.
 */
function bestFraction(state: SessionState, from: number): number {
  const duration = state.durationSec;
  return Math.min(1, intervalsLength(addInterval(state.attended, { start: Math.max(0, from), end: duration })) / duration);
}

/** the earliest video second still to be watched, prompt replays included */
export function earliestReplay(state: SessionState, pending: readonly PendingPrompt[]): number {
  let from = state.lastVideoTime ?? 0;
  for (const p of pending) if (p.replayTo !== undefined) from = Math.min(from, p.replayTo);
  return from;
}

/** Seconds that can still be missed (below 0: too many already); undefined without a known duration. */
export function attentionRoomSec(state: SessionState): number | undefined {
  if (!(state.durationSec > 0)) return undefined;
  return (bestFraction(state, state.lastVideoTime ?? 0) - state.policy.attentionMin) * state.durationSec;
}

/** from how many seconds of room attention counts as close / about to fail */
export function attentionLimits(state: SessionState): { close: number; danger: number } {
  const allowance = Math.max(0, (1 - state.policy.attentionMin) * state.durationSec);
  const close = Math.min(ATTENTION_CLOSE_SEC, allowance / 2);
  // at least one lapse (the grace period), so the last one is announced on short clips too
  const danger = Math.min(close, ATTENTION_DANGER_SEC, Math.max(state.policy.graceSec, allowance / 5));
  return { close, danger };
}

function secondsLeft(room: number): string {
  const n = Math.floor(room + EPS);
  if (n < 1) return "no time left to lose";
  return n === 1 ? "1 second left to lose" : `${n} seconds left to lose`;
}

function attentionOutlook(state: SessionState, ctx: OutlookContext): RuleOutlook {
  const min = state.policy.attentionMin;
  const room = attentionRoomSec(state);
  if (room === undefined) {
    const share = reachableFraction(state);
    if (effectiveDuration(state) < UNKNOWN_DURATION_MIN_SEC || share >= min - EPS) return { ...ON_TRACK, left: 1 };
    return { level: "close", rule: "attention", text: `Attention: ${percent(share)} so far, needs ${percent(min)}`, left: 0 };
  }
  if (room < -EPS) {
    const best = bestFraction(state, earliestReplay(state, ctx.pending));
    if (best < min - EPS) {
      return {
        level: "danger",
        rule: "attention",
        text: "Attention: too much missed to pass",
        failed: "attention-below-threshold",
        left: -1,
      };
    }
    return { level: "danger", rule: "attention", text: "Attention: only a prompt replay can still save this", left: 0 };
  }
  const allowance = (1 - min) * state.durationSec;
  const left = allowance > 0 ? Math.max(0, room) / allowance : 0;
  const { close, danger } = attentionLimits(state);
  // nothing missed yet: also with no room at all (100 % needed) all is well
  if (room > close + EPS || left >= 1 - EPS || allowance <= EPS) return { ...ON_TRACK, left };
  return {
    level: room <= danger + EPS ? "danger" : "close",
    rule: "attention",
    text: `Attention: ${secondsLeft(room)}`,
    left,
  };
}

// --- prompts --------------------------------------------------------------------

export interface PromptsRoom {
  /** how many more prompts can be missed, counting those checkable now; below 0: the rest can't make it */
  misses: number;
  missed: number;
  /** checkable prompts still to come that can be missed */
  ahead: number;
  /** not even with every open prompt passed, checkable or not */
  lost: boolean;
  /** how many of all scored prompts may be missed */
  allowed: number;
}

export function promptsRoom(state: SessionState, ctx: OutlookContext): PromptsRoom {
  const min = state.policy.promptsMin;
  const pendingIds = new Set(ctx.pending.map((p) => p.markerId));
  // a result of a prompt that runs again will be replaced
  const final = state.prompts.filter((r) => !pendingIds.has(r.markerId));
  const passed = final.filter((r) => r.passed).length;
  const missed = final.length - passed;
  const end = Math.max(state.durationSec, ctx.durationSec !== undefined && Number.isFinite(ctx.durationSec) ? ctx.durationSec : 0);
  const pending = ctx.pending.filter((p) => !(end > 0) || p.start < end);
  const scored = pending.filter((p) => p.checkable);
  const total = final.length + scored.length;
  const allowed = total - Math.ceil(min * total - EPS);
  const most = final.length + pending.length;
  return {
    misses: allowed - missed,
    missed,
    ahead: scored.filter((p) => !p.sure).length,
    allowed,
    lost: final.length > 0 && passed + pending.length < min * most - EPS,
  };
}

function promptsOutlook(state: SessionState, ctx: OutlookContext): RuleOutlook {
  const r = promptsRoom(state, ctx);
  const what = ctx.loop ? "this visit" : "this clip";
  if (r.lost) {
    return {
      level: "danger",
      rule: "prompts",
      text: ctx.loop ? "Too many missed prompts to finish this visit; the minutes still count" : "Prompts: too many missed to pass",
      ...(ctx.loop ? {} : { failed: "prompts-below-threshold" as const }),
      left: -1,
    };
  }
  const left = r.allowed > 0 ? Math.max(0, r.misses) / r.allowed : 0;
  if (r.misses < 0) return { level: "danger", rule: "prompts", text: "Prompts: too few left that can be checked now", left: 0 };
  // even missing all the others would do
  if (r.ahead <= r.misses) return { ...ON_TRACK, left: 1 };
  if (r.misses === 0) {
    // the prompt on screen has no replay left: this is the one that decides
    if (ctx.pending.some((p) => p.open && p.checkable && p.replayTo === undefined)) {
      return { level: "danger", rule: "prompts", text: `Missing this prompt fails ${what}`, left: 0 };
    }
    // every prompt needed, but none missed so far: nothing to warn about yet
    if (r.missed > 0) return { level: "danger", rule: "prompts", text: `One more missed prompt fails ${what}`, left: 0 };
  }
  if (r.misses === 1 && r.missed > 0) {
    return { level: "close", rule: "prompts", text: `Two more missed prompts fail ${what}`, left };
  }
  return { ...ON_TRACK, left };
}

// --- track ----------------------------------------------------------------------

function trackOutlook(state: SessionState): RuleOutlook {
  const { track } = state;
  const min = state.policy.trackMin;
  if (track === undefined || track >= min + TRACK_CLOSE_MARGIN - EPS) return { ...ON_TRACK, left: 1 };
  const d = state.durationSec;
  const late = d > 0 && (d - (state.lastVideoTime ?? 0)) / d < TRACK_DANGER_LEFT;
  return {
    level: track < min - EPS && late ? "danger" : "close",
    rule: "track",
    text: `Track: ${percent(track)} so far, needs ${percent(min)}`,
    left: min < 1 ? Math.max(0, track - min) / (1 - min) : 0,
  };
}

// --- all rules ------------------------------------------------------------------

const LEVELS: readonly OutlookLevel[] = ["ok", "close", "danger"];
const rank = (l: OutlookLevel): number => LEVELS.indexOf(l);

/** The rule closest to failing (a certain failure first, then the level, then the least room left). */
export function sessionOutlook(state: SessionState, ctx: OutlookContext): Outlook {
  if (state.phase === "ready" || state.phase === "aborted" || state.phase === "complete") return ON_TRACK;
  const { rules } = state.policy;
  const all: RuleOutlook[] = [];
  if (rules.includes("attention")) all.push(attentionOutlook(state, ctx));
  if (rules.includes("prompts")) all.push(promptsOutlook(state, ctx));
  if (rules.includes("track")) all.push(trackOutlook(state));
  all.sort((a, b) => Number(!!b.failed) - Number(!!a.failed) || rank(b.level) - rank(a.level) || a.left - b.left);
  const worst = all[0];
  if (!worst || worst.level === "ok") return ON_TRACK;
  const { left: _left, ...out } = worst;
  // a loop goes on whatever happens: worth knowing, never alarming
  return ctx.loop && out.level === "danger" ? { ...out, level: "close" } : out;
}

// --- over time ------------------------------------------------------------------

/** a better state (or another rule at the same level) shows only once it lasted this long */
export const OUTLOOK_HOLD_MS = 3000;
/** a failure has to last this long before the clip stops: results and replay seeks arrive a tick apart */
export const STOP_SETTLE_MS = 1000;

export interface OutlookWatch {
  /** what the indicator shows */
  shown: Outlook;
  /** a calmer or different outlook waiting to be shown */
  waitingKey?: string;
  waitingSinceMs?: number;
  failedSinceMs?: number;
  /** set once: stop the clip now, for this reason */
  stop?: AbortReason;
}

export const OUTLOOK_START: OutlookWatch = { shown: ON_TRACK };

const keyOf = (o: Outlook): string => `${o.level}:${o.rule ?? ""}:${o.failed ?? ""}`;

/**
 * Steadies the outlook for the indicator and decides when to stop. Worse
 * states show at once, except the track score's, which wavers; numbers within
 * a state always follow. blocked: a prompt is being answered or replayed, or
 * a spend prompt or mail draft is open, so the stop waits until that is done.
 */
export function watchOutlook(prev: OutlookWatch, next: Outlook, nowMs: number, blocked: boolean): OutlookWatch {
  const out: OutlookWatch = { shown: prev.shown };
  const key = keyOf(next);
  const worse = rank(next.level) > rank(prev.shown.level) && next.rule !== "track";
  if (key === keyOf(prev.shown) || worse || next.failed) out.shown = next;
  else {
    const since = prev.waitingKey === key && prev.waitingSinceMs !== undefined ? prev.waitingSinceMs : nowMs;
    if (nowMs - since >= OUTLOOK_HOLD_MS) out.shown = next;
    else {
      out.waitingKey = key;
      out.waitingSinceMs = since;
    }
  }
  if (next.failed && !blocked) {
    out.failedSinceMs = prev.failedSinceMs ?? nowMs;
    if (nowMs - out.failedSinceMs >= STOP_SETTLE_MS) out.stop = next.failed;
  }
  return out;
}

/** The clip mustn't stop now: the prompt on screen is still being judged. */
export function answeringPrompt(pending: readonly PendingPrompt[]): boolean {
  return pending.some((p) => p.open && p.checkable);
}
