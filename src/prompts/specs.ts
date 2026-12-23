// Prompt markers -> PromptSpecs: the windows the runner checks. Pure.

import { GAZE_TARGETS, PROMPT_ACTIONS } from "./types.ts";
import type { GazeTarget, MarkerInput, PromptAction, PromptCheck, PromptSpec } from "./types.ts";

/** Default check window per kind when a marker has no end (seconds). */
export const DEFAULT_PROMPT_WINDOWS: Readonly<Record<PromptCheck, number>> = {
  repeat: 6,
  gaze: 5,
  action: 5,
  spend: 10,
  mail: 20,
  say: 8,
  answer: 6,
};

/** Default windows of actions that take longer than a gesture (seconds; else the action window). */
export const DEFAULT_ACTION_WINDOWS: Readonly<Partial<Record<PromptAction, number>>> = {
  edge: 60,
  no_orgasm: 60,
  orgasm: 30,
};

/** slap_face without an end: seconds per slap when that takes longer than the action window */
export const SLAP_SEC = 1.5;

/** "{performer}" in a repeat or say title: the scene's (first) performer's name ("say my name") */
export const PERFORMER_PLACEHOLDER = "{performer}";

/** A repeat title's count suffix: "I obey ×5" (also "x5") -> { phrase: "I obey", count: 5 }. */
export function parseRepeatTitle(title: string): { phrase: string; count: number } {
  const m = /^(.*?\S)\s*[×x]\s*(\d{1,2})\s*$/i.exec(title.trim());
  // "x" only as a separate token ("relax" must stay)
  if (m && (/×/.test(title) || /\s[x]\s*\d{1,2}\s*$/i.test(title))) {
    const n = Number(m[2]);
    if (n >= 1) return { phrase: m[1]!.trim(), count: n };
  }
  return { phrase: title.trim(), count: 1 };
}

/**
 * Seconds a repeat window stays open past an explicit marker end. The marker
 * covers the clip saying the phrase; the viewer repeats it afterwards, and
 * the recognizer's final result only arrives once they stop speaking.
 */
export const REPEAT_TAIL_SEC = 3;

export const DEFAULT_HOLD_SEC = 2;
/** holdSec is never more than this share of the window */
export const MAX_HOLD_SHARE = 0.7;

export interface PromptSpecOptions {
  /** include spend prompts (the session/player handles them by default) */
  includeSpend?: boolean;
  /** override default windows */
  windows?: Partial<Record<PromptCheck, number>>;
  /** default hold time (seconds) */
  holdSec?: number;
  /** override REPEAT_TAIL_SEC */
  repeatTailSec?: number;
  /** the scene's performer names, for "{performer}" in titles (without one such prompts are skipped) */
  performerNames?: readonly string[];
}

export function isGazeTarget(s: string | undefined): s is GazeTarget {
  return s !== undefined && (GAZE_TARGETS as readonly string[]).includes(s);
}

export function isPromptAction(s: string | undefined): s is PromptAction {
  return s !== undefined && (PROMPT_ACTIONS as readonly string[]).includes(s);
}

/**
 * Specs for every marker with a valid `check`, sorted by start. repeat:
 * a "×N" suffix becomes spec.count (slap_face too); repeat and say: "{performer}" becomes
 * the first performer's name. Skipped:
 * markers without check, spend (unless includeSpend), mail, gaze with a missing or
 * unknown target, action with a missing or unknown action, repeat with an
 * empty phrase, non-finite times. A missing or non-positive end falls back to
 * start + default window; an explicit repeat end gets REPEAT_TAIL_SEC added.
 */
export function promptSpecs(markers: MarkerInput[], opts?: PromptSpecOptions): PromptSpec[] {
  const windows = { ...DEFAULT_PROMPT_WINDOWS, ...opts?.windows };
  const defaultHold = opts?.holdSec ?? DEFAULT_HOLD_SEC;
  const repeatTail = Math.max(0, opts?.repeatTailSec ?? REPEAT_TAIL_SEC);
  const out: PromptSpec[] = [];
  for (const m of markers) {
    const check = m.check;
    if (check === undefined) continue;
    if (check === "spend" && !opts?.includeSpend) continue;
    // the session handles mail prompts (player/mail.ts)
    if (check === "mail") continue;
    if (!Number.isFinite(m.seconds)) continue;
    const start = Math.max(0, m.seconds);
    const explicitEnd = m.endSeconds !== undefined && Number.isFinite(m.endSeconds) && m.endSeconds > start;
    const spoken = check === "repeat" || check === "say" || check === "answer";
    const actionWindow = check === "action" && isPromptAction(m.action) && opts?.windows?.action === undefined ? DEFAULT_ACTION_WINDOWS[m.action] : undefined;
    const slaps = check === "action" && m.action === "slap_face" ? parseRepeatTitle(m.title).count : 1;
    const end = explicitEnd ? m.endSeconds! + (spoken ? repeatTail : 0) : start + Math.max(actionWindow ?? windows[check], slaps > 1 ? slaps * SLAP_SEC : 0);
    const spec: PromptSpec = {
      markerId: m.id,
      check,
      start,
      end,
      title: m.title,
      holdSec: Math.max(0, Math.min(defaultHold, MAX_HOLD_SHARE * (end - start))),
    };
    if (m.replay !== undefined) spec.replay = m.replay;
    if (check === "gaze") {
      if (!isGazeTarget(m.target)) continue;
      spec.target = m.target;
    } else if (check === "action") {
      if (!isPromptAction(m.action)) continue;
      spec.action = m.action;
      if (slaps > 1) spec.count = slaps;
    } else if (check === "repeat" || check === "say") {
      let title = m.title;
      if (title.includes(PERFORMER_PLACEHOLDER)) {
        const name = opts?.performerNames?.find((n) => n.trim() !== "");
        if (name === undefined) continue;
        title = title.split(PERFORMER_PLACEHOLDER).join(name.trim());
      }
      if (check === "repeat") {
        const { phrase, count } = parseRepeatTitle(title);
        title = phrase;
        if (count > 1) spec.count = count;
      }
      if (title.trim() === "") continue;
      spec.title = title.trim();
    }
    out.push(spec);
  }
  return out.sort((a, b) => a.start - b.start || a.end - b.end || (a.markerId < b.markerId ? -1 : 1));
}

/** Specs whose window contains videoTime (start inclusive, end exclusive). */
export function activeAt(specs: PromptSpec[], videoTime: number): PromptSpec[] {
  return specs.filter((s) => videoTime >= s.start && videoTime < s.end);
}
