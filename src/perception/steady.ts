// Steadies MediaPipe's landmarks. The models find the points anew in every
// picture, so in dim light or with half-hidden limbs they wobble and
// sometimes jump for a single frame while the person holds still, and every
// limit measured on them flickers. Pure.
//
// A resting point that suddenly jumps is held for one frame and followed only
// if the next frame agrees; the rest goes through a one-euro filter (Casiez et
// al. 2012): strong smoothing at rest, hardly any during movement. No median:
// it would flatten fast strokes, more so when the analysis is slow.

import type { NormPoint } from "../prompts/types.ts";

export const STEADY = {
  /** cutoff at rest, Hz: lower is calmer and slower */
  minCutoffHz: 0.4,
  /** speed that counts as wobble and leaves the filter closed, frame heights per second */
  wobbleSpeed: 0.06,
  /** how much speed beyond that opens the filter */
  beta: 40,
  /** cutoff of the speed estimate, Hz */
  speedCutoffHz: 2,
  /** a jump beyond this (frame heights) of a resting point is held for one frame */
  jump: 0.06,
  /** a point that jumps again this soon is moving, not misplaced: no second hold, seconds */
  holdAgainSec: 1.5,
  /** "resting": recent mean speed below this, frame heights per second */
  restSpeed: 0.15,
  /** cutoff of that mean speed, Hz */
  restCutoffHz: 1,
  /** visibility follows with this time constant, ms */
  visibilityMs: 200,
  /** a longer gap between frames (or a lost person) starts afresh, ms */
  maxGapMs: 600,
  /** hands: the same hand if its wrist moved at most this far, frame widths */
  sameHand: 0.2,
} as const;

const alpha = (cutoffHz: number, dtSec: number): number => 1 / (1 + 1 / (2 * Math.PI * cutoffHz * dtSec));

interface Axis {
  value: number;
  speed: number;
}

interface Point {
  x: Axis;
  y: Axis;
  /** recent mean speed */
  moving: number;
  /** the last frame was skipped as a jump */
  held: boolean;
  /** since the last such frame, seconds */
  sinceHeld: number;
  visibility: number | undefined;
}

function stepAxis(a: Axis, v: number, dtSec: number, scale: number): void {
  a.speed += alpha(STEADY.speedCutoffHz, dtSec) * (((v - a.value) * scale) / dtSec - a.speed);
  a.value += alpha(STEADY.minCutoffHz + STEADY.beta * Math.max(0, Math.abs(a.speed) - STEADY.wobbleSpeed), dtSec) * (v - a.value);
}

function stepPoint(s: Point, p: NormPoint, dtSec: number, aspect: number): void {
  const jump = Math.hypot((p.x - s.x.value) * aspect, p.y - s.y.value);
  s.sinceHeld += dtSec;
  if (!s.held && jump > STEADY.jump && s.moving < STEADY.restSpeed) {
    // jumping on and on: a large quick stroke at a low rate
    const again = s.sinceHeld <= STEADY.holdAgainSec;
    s.sinceHeld = 0;
    s.held = !again;
  } else s.held = false;
  if (s.held) {
    return;
  }
  stepAxis(s.x, p.x, dtSec, aspect);
  stepAxis(s.y, p.y, dtSec, 1);
  s.moving += alpha(STEADY.restCutoffHz, dtSec) * (Math.hypot(s.x.speed, s.y.speed) - s.moving);
}

export interface PointSteadier {
  /** the points of one frame, in the same order every time; undefined = not found */
  push(t: number, points: readonly NormPoint[] | undefined, aspect?: number): NormPoint[] | undefined;
  reset(): void;
}

export function createPointSteadier(): PointSteadier {
  let last: { t: number; points: Point[] } | undefined;
  return {
    push(t, points, aspect = 4 / 3) {
      if (!points) return undefined;
      const dt = last ? t - last.t : Infinity;
      if (!last || !(dt > 0) || dt > STEADY.maxGapMs || last.points.length !== points.length) {
        const axis = (v: number): Axis => ({ value: v, speed: 0 });
        last = { t, points: points.map((p) => ({ x: axis(p.x), y: axis(p.y), moving: 0, held: false, sinceHeld: Infinity, visibility: p.visibility })) };
        return points.map((p) => ({ ...p }));
      }
      last.t = t;
      const dtSec = dt / 1000;
      const k = 1 - Math.exp(-dt / STEADY.visibilityMs);
      return last.points.map((s, i) => {
        const p = points[i]!;
        stepPoint(s, p, dtSec, aspect);
        const out: NormPoint = { x: s.x.value, y: s.y.value };
        if (p.visibility !== undefined) {
          s.visibility = s.visibility === undefined ? p.visibility : s.visibility + k * (p.visibility - s.visibility);
          out.visibility = s.visibility;
        }
        return out;
      });
    },
    reset() {
      last = undefined;
    },
  };
}

/** The same for hands, which the model lists in any order: each keeps its filter by the nearest wrist. */
export function createHandsSteadier(): { push(t: number, hands: readonly (readonly NormPoint[])[], aspect?: number): NormPoint[][]; reset(): void } {
  let tracks: { wrist: NormPoint; t: number; steadier: PointSteadier }[] = [];
  return {
    push(t, hands, aspect) {
      const free = tracks.filter((k) => t - k.t <= STEADY.maxGapMs);
      const next: typeof tracks = [];
      const out = hands.map((h) => {
        const wrist = h[0]!;
        const d = (k: (typeof tracks)[number]) => Math.hypot(k.wrist.x - wrist.x, k.wrist.y - wrist.y);
        const near = free.length ? free.reduce((a, b) => (d(b) < d(a) ? b : a)) : undefined;
        const track = near && d(near) <= STEADY.sameHand ? near : { wrist, t, steadier: createPointSteadier() };
        if (track === near) free.splice(free.indexOf(near), 1);
        track.wrist = wrist;
        track.t = t;
        next.push(track);
        return track.steadier.push(t, h, aspect)!;
      });
      // a hand missed for a frame keeps its filter
      tracks = [...next, ...free];
      return out;
    },
    reset() {
      tracks = [];
    },
  };
}
