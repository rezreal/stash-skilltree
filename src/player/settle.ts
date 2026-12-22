// Waiting for the window's geometry after requestFullscreen(): the promise
// resolves before the window has its new size (macOS animates it for up to a
// second), so a size read too early is the old window's.

import { windowDisplay } from "../gaze/index.ts";

export interface SettleOptions<T> {
  read: () => T;
  same: (a: T, b: T) => boolean;
  /** the value is one we expect at the end, e.g. the window fills the display */
  expected?: (v: T) => boolean;
  /** unchanged for this long = settled */
  quietMs?: number;
  /** give up waiting for `expected` after this long; quietMs still has to pass */
  timeoutMs?: number;
  /** stop waiting altogether after this long */
  maxMs?: number;
  pollMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** The value once it is stable, undefined when it never was. */
export async function waitUntilSettled<T>(o: SettleOptions<T>): Promise<T | undefined> {
  const { read, same, expected = () => true, quietMs = 250, timeoutMs = 3000, maxMs = 6000, pollMs = 50 } = o;
  const now = o.now ?? (() => performance.now());
  const sleep = o.sleep ?? ((ms) => new Promise<void>((r) => setTimeout(r, ms)));
  const start = now();
  let value = read();
  let since = start;
  for (;;) {
    await sleep(pollMs);
    const t = now();
    const next = read();
    if (!same(next, value)) since = t;
    value = next;
    // an unexpected size may still be the old window's, however long it holds still
    if (t - since >= quietMs && (expected(value) || t - start >= timeoutMs)) return value;
    if (t - start >= maxMs) return undefined;
  }
}

/** Where the calibration is drawn and on which display, all in CSS px. */
export interface Stage {
  /** the calibration element in the viewport */
  left: number;
  top: number;
  width: number;
  height: number;
  /** the display (windowDisplay) */
  display: { x: number; y: number; width: number; height: number };
}

const near = (a: number, b: number) => Math.abs(a - b) <= 1;

export function sameStage(a: Stage, b: Stage): boolean {
  return (
    near(a.left, b.left) &&
    near(a.top, b.top) &&
    near(a.width, b.width) &&
    near(a.height, b.height) &&
    near(a.display.x, b.display.x) &&
    near(a.display.y, b.display.y) &&
    near(a.display.width, b.display.width) &&
    near(a.display.height, b.display.height)
  );
}

/**
 * The element fills the display. Page zoom changes the element's CSS size
 * but not its shape, and a window with tabs and an address bar has another
 * shape, so the shapes are compared; `outer` (the window, not zoomed) must
 * have the display's size.
 */
export function fillsDisplay(s: Stage, outer: { width: number; height: number }): boolean {
  if (!(s.width > 0 && s.height > 0)) return false;
  const shape = s.width / s.height / (s.display.width / s.display.height);
  return Math.abs(shape - 1) < 0.01 && Math.abs(outer.width - s.display.width) <= 2 && Math.abs(outer.height - s.display.height) <= 2;
}

export function readStage(el: Element): Stage {
  const { left, top, width, height } = el.getBoundingClientRect();
  return { left, top, width, height, display: windowDisplay() };
}

/** Where `el` ends up after requestFullscreen(), or where it is without fullscreen. */
export function settleStage(el: Element): Promise<Stage | undefined> {
  const fullscreen = document.fullscreenElement !== null;
  return waitUntilSettled({
    read: () => readStage(el),
    same: sameStage,
    expected: (s) => !fullscreen || fillsDisplay(s, { width: window.outerWidth, height: window.outerHeight }),
  });
}
