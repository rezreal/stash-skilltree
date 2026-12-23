// Where the viewer's cheeks and throat are in the webcam picture, and how near
// a hand is to them (slap_face, hand_on_throat). Pure.
//
// Everything is measured in shoulder widths (about 38 cm) along the head's own
// "down" (nose to mouth), so distance to the camera and a tilted head don't
// matter. A laptop camera often cuts the shoulders off or sees them from an
// angle: the distance between the eyes then gives the scale. No hips needed.
//
// A hand is judged by its fingers' middle, not by its fingertips alone: with
// the fingertips at the mouth the knuckles are already below the chin, and
// with the fingertips at the nose the knuckles are often in front of a cheek.

import { POSE } from "../prompts/types.ts";
import type { CheekHand, HeadPlace, NormPoint } from "../prompts/types.ts";

/** Sizes in shoulder widths. Estimated from an average adult, not measured on a camera. */
export const GESTURE_ZONES = {
  minVisibility: 0.3,
  shoulderVisibility: 0.5,
  /** between the eyes' centres */
  eyeDistance: 0.16,
  /** the eyes may claim at most this many times the shoulders' scale (a body seen from the side) */
  maxOverShoulders: 2.5,
  eyesToNose: 0.12,
  noseToMouth: 0.1,
  noseToMouthMin: 0.08,
  noseToMouthMax: 0.16,
  /** nose to the line between the shoulders when they are out of the picture */
  noseToShoulders: 0.65,
  /** a hand may hide the head this long: it stays where it was last seen, ms */
  headMemoryMs: 700,
  /** cheek: an ellipse this far to the side of and below the nose tip */
  cheek: { side: 0.2, below: 0.04, width: 0.13, height: 0.17 },
  /** a turned head: the cheeks follow the ears by this share, at most this far */
  cheekFollow: 0.5,
  cheekFollowMax: 0.12,
  /** fingertips here are at the nose or the mouth, so the hand isn't on a cheek */
  noseMouth: { side: 0.07, above: 0.1, below: 0.17 },
  /** throat: between these shares of the way from the mouth to the shoulders, rounded by `round`, this wide to each side */
  throat: { from: 0.42, to: 0.7, round: 0.07, side: 0.2 },
  /** the way from the mouth to the shoulders is taken to be at least this long */
  minNeck: 0.3,
  /** a hand that reaches above this share of the way, in the middle, is at the chin or the mouth */
  chin: 0.2,
  chinSide: 0.12,
  /** a closed hand this high is one the chin rests on */
  fistChin: 0.36,
  fistCurled: 3,
  /** fingertips to the side above this share lie on the cheek (the chin in the palm) */
  cheekTips: -0.05,
  /** what a hand at another place reads at least */
  elsewhere: 1.25,
  /** pose finger points are knuckles: the fingertip is this share of wrist-to-knuckle further on */
  tipShare: 0.6,
  /** hands with their wrists or fingers this near each other may be mixed up */
  mixedHands: 0.4,
  /** wrist to knuckle is at most this long; longer is a misplaced point */
  maxPalm: 0.45,
  /** a hand-model hand belongs to the pose hand whose wrist is this near */
  sameWrist: 0.5,
} as const;

const Z = GESTURE_ZONES;

interface P {
  x: number;
  y: number;
}
/** 0: the cheek on the left of the (unmirrored) picture, 1: on the right */
export type CheekSide = 0 | 1;
type Hands = readonly (readonly NormPoint[])[];

const visible = (p: NormPoint | undefined, min: number): p is NormPoint => !!p && (p.visibility === undefined || p.visibility >= min);
const mid = (a: P, b: P): P => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const minus = (a: P, b: P): P => ({ x: a.x - b.x, y: a.y - b.y });
const dist = (a: P, b: P): number => Math.hypot(a.x - b.x, a.y - b.y);
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** The head and neck in the picture; undefined without a face in the pose or a scale. */
export function locateHead(pose: readonly NormPoint[] | undefined, aspect = 4 / 3): HeadPlace | undefined {
  if (!pose) return undefined;
  /** in frame heights */
  const at = (i: number, min: number = Z.minVisibility): P | undefined => {
    const p = pose[i];
    return visible(p, min) ? { x: p.x * aspect, y: p.y } : undefined;
  };
  const pair = (i: number, j: number, min?: number) => {
    const a = at(i, min);
    const b = at(j, min);
    return a && b ? { mid: mid(a, b), apart: dist(a, b) } : undefined;
  };
  const shoulders = pair(POSE.leftShoulder, POSE.rightShoulder, Z.shoulderVisibility);
  const eyes = pair(POSE.leftEye, POSE.rightEye);
  const byEyes = (eyes?.apart ?? 0) / Z.eyeDistance;
  const unit = shoulders ? Math.max(shoulders.apart, Math.min(byEyes, Z.maxOverShoulders * shoulders.apart)) : byEyes;
  if (!(unit > 0)) return undefined;

  const noseSeen = at(POSE.nose);
  if (!noseSeen && !eyes) return undefined;
  const nose = noseSeen ?? { x: eyes!.mid.x, y: eyes!.mid.y + Z.eyesToNose * unit };
  let down: P = { x: 0, y: 1 };
  let toMouth: number = Z.noseToMouth;
  const mouth = noseSeen && pair(POSE.mouthLeft, POSE.mouthRight)?.mid;
  if (mouth) {
    const d = dist(mouth, nose);
    // shorter: the face points up or down at the camera and the direction is noise
    if (d >= (Z.noseToMouthMin / 2) * unit) down = { x: (mouth.x - nose.x) / d, y: (mouth.y - nose.y) / d };
    toMouth = clamp(d / unit, Z.noseToMouthMin, Z.noseToMouthMax);
  }
  const lips = { x: nose.x + down.x * toMouth * unit, y: nose.y + down.y * toMouth * unit };
  const ears = pair(POSE.leftEar, POSE.rightEar)?.mid;
  const aside = ears ? (across(minus(ears, nose), down) / unit) * Z.cheekFollow : 0;
  return {
    aspect,
    unit,
    nose,
    down,
    cheeks: clamp(aside, -Z.cheekFollowMax, Z.cheekFollowMax),
    mouth: lips,
    shoulders: shoulders?.mid ?? { x: nose.x + down.x * Z.noseToShoulders * unit, y: nose.y + down.y * Z.noseToShoulders * unit },
  };
}

/** The share of v across `down`: positive to the right of the picture for an upright head. */
const across = (v: P, down: P): number => v.x * down.y - v.y * down.x;
const along = (v: P, down: P): number => v.x * down.x + v.y * down.y;

interface Hand {
  /** the pose's left (0) or right (1) hand */
  hand: 0 | 1;
  /** the knuckles instead when it isn't seen */
  wrist: P;
  /** middle of the knuckles, of the fingers and of the fingertips, in frame heights */
  knuckles: P;
  fingers: P;
  tips: P;
  index: P;
  /** every point that belongs to the hand itself, without the wrist */
  all: P[];
  curled: number;
}

const FINGERS = [
  [8, 6],
  [12, 10],
  [16, 14],
  [20, 18],
] as const;

const mean = (points: readonly P[]): P => ({
  x: points.reduce((a, p) => a + p.x, 0) / points.length,
  y: points.reduce((a, p) => a + p.y, 0) / points.length,
});

/** the hand model's hands, and the pose's for those it didn't find */
function handsOf(pose: readonly NormPoint[] | undefined, hands: Hands, head: HeadPlace): Hand[] {
  const at = (p: NormPoint): P => ({ x: p.x * head.aspect, y: p.y });
  const out: Hand[] = [];
  const wrists: P[] = [];
  const found = hands.filter((h) => h.length >= 21);
  const sides = sidesOf(found.map((h) => at(h[0]!)), pose, head.aspect);
  for (const [n, h] of found.entries()) {
    const p = h.map(at);
    const wrist = p[0]!;
    wrists.push(wrist);
    const knuckles = mean([5, 9, 13, 17].map((i) => p[i]!));
    const tips = mean(FINGERS.map(([tip]) => p[tip]!));
    const curled = FINGERS.filter(([tip, joint]) => dist(p[tip]!, wrist) < dist(p[joint]!, wrist)).length;
    out.push({ hand: sides[n]!, wrist, knuckles, tips, fingers: mid(knuckles, tips), index: p[8]!, all: p.slice(1), curled });
  }
  for (const [hand, w, i, k] of [
    [0, POSE.leftWrist, POSE.leftIndex, POSE.leftPinky],
    [1, POSE.rightWrist, POSE.rightIndex, POSE.rightPinky],
  ] as const) {
    const pw = pose?.[w];
    const wrist = visible(pw, Z.minVisibility) ? at(pw) : undefined;
    if (wrist && wrists.some((o) => dist(o, wrist) <= Z.sameWrist * head.unit)) continue;
    const points = [pose?.[i], pose?.[k]].filter((p): p is NormPoint => visible(p, Z.minVisibility)).map(at);
    if (points.length === 0) continue;
    const tipOf = (p: P): P =>
      wrist && dist(p, wrist) <= Z.maxPalm * head.unit ? { x: p.x + Z.tipShare * (p.x - wrist.x), y: p.y + Z.tipShare * (p.y - wrist.y) } : p;
    const knuckles = mean(points);
    const tips = mean(points.map(tipOf));
    out.push({ hand, wrist: wrist ?? knuckles, knuckles, tips, fingers: mid(knuckles, tips), index: tipOf(points[0]!), all: [...points, ...points.map(tipOf)], curled: 0 });
  }
  return out;
}

/** Each seen hand's place at the cheek on the left and on the right of the picture. */
export function cheekHands(pose: readonly NormPoint[] | undefined, hands: Hands, head: HeadPlace): CheekHand[] {
  const local = (p: P) => {
    const v = minus(p, head.nose);
    return { u: across(v, head.down) / head.unit, v: along(v, head.down) / head.unit };
  };
  const all = handsOf(pose, hands, head);
  const [a, b] = all;
  const mixed = !!a && !!b && Math.min(dist(a.fingers, b.fingers), dist(a.wrist, b.wrist)) < Z.mixedHands * head.unit;
  return all.map((h) => {
    const atNose = [h.index, h.tips].some((p) => {
      const { u, v } = local(p);
      return Math.abs(u) <= Z.noseMouth.side && v >= -Z.noseMouth.above && v <= Z.noseMouth.below;
    });
    const at = (side: CheekSide): CheekHand["at"][0] => {
      const offset = (p: P): P => {
        const { u, v } = local(p);
        return { x: (u - head.cheeks - (side === 0 ? -1 : 1) * Z.cheek.side) / Z.cheek.width, y: (v - Z.cheek.below) / Z.cheek.height };
      };
      const near = Math.min(...[h.knuckles, h.fingers, h.tips].map((p) => Math.hypot(offset(p).x, offset(p).y)));
      return { reach: atNose ? Math.max(near, Z.elsewhere) : near, from: offset(h.fingers) };
    };
    return { hand: h.hand, ...(mixed ? { mixed } : {}), at: [at(0), at(1)] };
  });
}

/** The hands of the hand model as the pose's left (0) or right (1) one, by the nearer wrist; never both the same. */
function sidesOf(wrists: readonly P[], pose: readonly NormPoint[] | undefined, aspect: number): (0 | 1)[] {
  const to = (w: P, i: number): number => {
    const p = pose?.[i];
    return p ? dist(w, { x: p.x * aspect, y: p.y }) : 0;
  };
  /** how much nearer the left wrist is */
  const left = wrists.map((w) => to(w, POSE.rightWrist) - to(w, POSE.leftWrist));
  if (left.length === 2) return left[0]! >= left[1]! ? [0, 1] : [1, 0];
  return left.map((d) => (d >= 0 ? 0 : 1));
}

/** the neck's direction, and its length in shoulder widths */
function neckOf(head: HeadPlace): { down: P; length: number } {
  const v = minus(head.shoulders, head.mouth);
  const d = Math.hypot(v.x, v.y);
  const length = d / head.unit;
  // the head hangs onto the chest: its own direction is steadier
  return length < Z.minNeck ? { down: head.down, length: Z.minNeck } : { down: { x: v.x / d, y: v.y / d }, length };
}

/**
 * How near the nearest hand is to the throat: 1 = the edge of the zone. A hand
 * at the mouth or chin, a fist or palm the chin rests on, and a hand on the
 * chest read more than 1. undefined while no hand is seen.
 */
export function handToThroatReach(pose: readonly NormPoint[] | undefined, hands: Hands, head: HeadPlace): number | undefined {
  const all = handsOf(pose, hands, head);
  if (all.length === 0) return undefined;
  const neck = neckOf(head);
  /** u: to the side in shoulder widths, s: share of the way down to the shoulders */
  const local = (p: P) => {
    const v = minus(p, head.mouth);
    return { u: across(v, neck.down) / head.unit, s: along(v, neck.down) / head.unit / neck.length };
  };
  const T = Z.throat;
  return Math.min(
    ...all.map((h) => {
      const { u, s } = local(h.fingers);
      const over = (s < T.from ? T.from - s : s > T.to ? s - T.to : 0) * neck.length;
      const near = Math.hypot(u / T.side, over / T.round);
      const points = h.all.map(local);
      const atChin = points.some((p) => Math.abs(p.u) < Z.chinSide && p.s < Z.chin);
      const onFist = h.curled >= Z.fistCurled && Math.min(...points.map((p) => p.s)) < Z.fistChin;
      const onCheek = points.some((p) => Math.abs(p.u) >= Z.chinSide && p.s < Z.cheekTips);
      return atChin || onFist || onCheek ? Math.max(near, Z.elsewhere) : near;
    }),
  );
}

// --- outlines for the picture --------------------------------------------------------

const OUTLINE_POINTS = 28;
const circle = Array.from({ length: OUTLINE_POINTS }, (_, i) => (2 * Math.PI * i) / OUTLINE_POINTS);
const place = (head: HeadPlace, from: P, down: P, u: number, v: number): NormPoint => ({
  x: (from.x + (u * down.y + v * down.x) * head.unit) / head.aspect,
  y: from.y + (v * down.y - u * down.x) * head.unit,
});

/** The edge of a cheek's zone, in the frame's normalized coordinates. */
export function cheekOutline(head: HeadPlace, side: CheekSide): NormPoint[] {
  const c = Z.cheek;
  const u = head.cheeks + (side === 0 ? -1 : 1) * c.side;
  return circle.map((a) => place(head, head.nose, head.down, u + c.width * Math.cos(a), c.below + c.height * Math.sin(a)));
}

/** The edge of the throat's zone, in the frame's normalized coordinates. */
export function throatOutline(head: HeadPlace): NormPoint[] {
  const neck = neckOf(head);
  const T = Z.throat;
  return circle.map((a) => {
    const end = Math.sin(a) < 0 ? T.from : T.to;
    return place(head, head.mouth, neck.down, T.side * Math.cos(a), end * neck.length + T.round * Math.sin(a));
  });
}
