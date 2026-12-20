// Marker windows: when a prompt or spend marker is being checked.
// A spend marker titled "?" or "any" is a free spend: the viewer picks the
// amount (1 up to the balance); its prompt carries the minimum (1) and
// `free`, and the session records the chosen amount.
// Pure, tested under node --test.
import type { Id, MarkerInput } from "../core/types.ts";
import { FREE_SPEND_MIN, isFreeSpend, parseSpendAmount } from "../core/graph.ts";
import type { SpendEvent } from "../play/types.ts";

/** window length for markers without end_seconds */
export const DEFAULT_WINDOW_SEC = 10;

export interface MarkerWindow {
  start: number;
  end: number;
}

/** [seconds, end_seconds), or a default-length window when there is no end */
export function markerWindow(m: MarkerInput, defaultSec = DEFAULT_WINDOW_SEC): MarkerWindow {
  const start = Math.max(0, m.seconds);
  const end = m.endSeconds !== undefined && m.endSeconds > start ? m.endSeconds : start + defaultSec;
  return { start, end };
}

export interface SpendPrompt {
  marker: MarkerInput;
  /** coins asked for; for a free spend the least it takes (FREE_SPEND_MIN) */
  amount: number;
  /** the viewer chooses the amount ("?" / "any" title) */
  free?: boolean;
  window: MarkerWindow;
}

/** spend markers with a readable amount (or a free one), by start time */
export function spendPrompts(markers: MarkerInput[]): SpendPrompt[] {
  const out: SpendPrompt[] = [];
  for (const m of markers) {
    if (m.check !== "spend") continue;
    if (isFreeSpend(m.title)) {
      out.push({ marker: m, amount: FREE_SPEND_MIN, free: true, window: markerWindow(m) });
      continue;
    }
    const amount = parseSpendAmount(m.title);
    if (amount === undefined || amount <= 0) continue;
    out.push({ marker: m, amount, window: markerWindow(m) });
  }
  return out.sort((a, b) => a.window.start - b.window.start);
}

/** coins a free spend dialog suggests when the balance allows */
export const FREE_SPEND_DEFAULT = 10;

/** the amount a free spend dialog starts at: 10, or the whole balance when that is less (never below the minimum) */
export function freeSpendDefault(balance: number): number {
  return clampSpendAmount(FREE_SPEND_DEFAULT, balance);
}

/**
 * A chosen free-spend amount as a whole number in [FREE_SPEND_MIN, balance].
 * A balance below the minimum still yields the minimum (the dialog then
 * says it isn't affordable); unreadable input falls back to the minimum.
 */
export function clampSpendAmount(n: number, balance: number): number {
  const max = Math.max(FREE_SPEND_MIN, Math.floor(Number.isFinite(balance) ? balance : FREE_SPEND_MIN));
  if (!Number.isFinite(n)) return FREE_SPEND_MIN;
  return Math.min(max, Math.max(FREE_SPEND_MIN, Math.floor(n)));
}

/**
 * The amount typed into a free spend dialog, or undefined when it isn't a
 * whole number from FREE_SPEND_MIN to the balance.
 */
export function parseChosenSpend(text: string, balance: number): number | undefined {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return undefined;
  const n = Number(t);
  return Number.isSafeInteger(n) && n >= FREE_SPEND_MIN && n <= balance ? n : undefined;
}

/**
 * The coins a decision on a spend prompt records: the prompt's amount, or
 * for a free spend the chosen one (clamped to [1, balance]).
 */
export function spendAmountFor(prompt: Pick<SpendPrompt, "amount" | "free">, chosen: number | undefined, balance: number): number {
  if (!prompt.free) return prompt.amount;
  return clampSpendAmount(chosen ?? freeSpendDefault(balance), balance);
}

/** the spend prompt to ask now: t inside its window and not decided yet */
export function pendingSpend(prompts: SpendPrompt[], decided: SpendEvent[], t: number): SpendPrompt | undefined {
  const done = new Set<Id>(decided.map((d) => d.markerId));
  return prompts.find((p) => !done.has(p.marker.id) && t >= p.window.start && t < p.window.end);
}

/**
 * Spend prompts whose window lies behind t without a decision, e.g. because
 * the viewer seeked over them. They count as declined: a spend prompt
 * can't be skipped.
 */
export function missedSpends(prompts: SpendPrompt[], decided: SpendEvent[], t: number): SpendPrompt[] {
  const done = new Set<Id>(decided.map((d) => d.markerId));
  return prompts.filter((p) => !done.has(p.marker.id) && t >= p.window.end);
}

/** coins spent in this session so far */
export function spentInSession(spends: SpendEvent[]): number {
  let n = 0;
  for (const s of spends) if (s.accepted) n += s.amount;
  return n;
}
