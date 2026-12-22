// One 3D body from two webcams. Pure.
//
// MediaPipe guesses a 3D body (metres, world landmarks) from each picture:
// good across the picture, poor in depth. A second camera from another side
// sees that depth across its own picture. So the two bodies are turned onto
// each other and every point is a weighted mean that trusts each camera
// little along its own line of sight.
//
// No calibration: how the cameras are turned to each other follows from the
// two bodies (Horn's quaternion method), gathered over several seconds since
// the cameras stand still while single frames are noisy. When a camera is
// moved, the bodies stop agreeing and the turn is found anew.
//
// The two pictures are taken at different times. A fast hand moves several
// centimetres in between, so one camera's body is interpolated to the time of
// the other's.
//
// The result's y axis is the real "down": webcams are tilted up or down but
// hardly ever sideways, so it is square to both cameras' horizontal axes.

import type { Body3D, CombineState, Point3 } from "../prompts/types.ts";
import { POSE } from "../prompts/types.ts";

export const COMBINE = {
  /** how much a camera's depth counts, against 1 across its picture */
  depthTrust: 0.1,
  /** the turn follows with this time constant once settled, ms */
  memoryMs: 15_000,
  /** pairs of bodies before the turn is used */
  settlePairs: 10,
  /** points both cameras must see */
  minShared: 5,
  minVisibility: 0.5,
  /** the lines of sight must differ by this much, degrees (about 40 really: flattened depth makes it look less): else depth stays a guess */
  minAngleDeg: 35,
  /** once combined, down to this */
  keepAngleDeg: 30,
  /** mean distance between the two bodies, metres: combined below the first, given up above the second */
  agreeM: 0.13,
  disagreeM: 0.18,
  /** disagreeing for this long: the turn is found anew, ms */
  relearnMs: 2500,
  /** the pictures of a pair are at most this far apart, ms */
  maxGapMs: 400,
  /** down is taken from the first camera when the two differ by more than this, degrees */
  maxTiltDeg: 45,
} as const;

type V = readonly [number, number, number];
type M = readonly [V, V, V];

const dot = (a: V, b: V): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: V, b: V): V => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: V): V => {
  const n = Math.hypot(...a) || 1;
  return [a[0] / n, a[1] / n, a[2] / n];
};
const apply = (m: M, a: V): V => [dot(m[0], a), dot(m[1], a), dot(m[2], a)];
/** the transposed matrix times a: the turn back */
const back = (m: M, a: V): V => [
  m[0][0] * a[0] + m[1][0] * a[1] + m[2][0] * a[2],
  m[0][1] * a[0] + m[1][1] * a[1] + m[2][1] * a[2],
  m[0][2] * a[0] + m[1][2] * a[1] + m[2][2] * a[2],
];

/** the rotation that best turns a onto b, from the sums S[i][j] of a_i * b_j (Horn 1987) */
export function rotationFrom(S: readonly (readonly number[])[]): M {
  const [[xx, xy, xz], [yx, yy, yz], [zx, zy, zz]] = S as [V, V, V];
  const N = [
    [xx + yy + zz, yz - zy, zx - xz, xy - yx],
    [yz - zy, xx - yy - zz, xy + yx, zx + xz],
    [zx - xz, xy + yx, yy - xx - zz, yz + zy],
    [xy - yx, zx + xz, yz + zy, zz - xx - yy],
  ];
  // Jacobi: the eigenvector of the largest eigenvalue is the quaternion
  const E: number[][] = [0, 1, 2, 3].map((i) => [0, 1, 2, 3].map((j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 12; sweep++) {
    for (let p = 0; p < 3; p++) {
      for (let q = p + 1; q < 4; q++) {
        const off = N[p]![q]!;
        if (Math.abs(off) < 1e-15) continue;
        const theta = (N[q]![q]! - N[p]![p]!) / (2 * off);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < 4; k++) {
          const a = N[k]![p]!;
          const b = N[k]![q]!;
          N[k]![p] = c * a - s * b;
          N[k]![q] = s * a + c * b;
        }
        for (let k = 0; k < 4; k++) {
          const a = N[p]![k]!;
          const b = N[q]![k]!;
          N[p]![k] = c * a - s * b;
          N[q]![k] = s * a + c * b;
          const e = E[k]![p]!;
          const f = E[k]![q]!;
          E[k]![p] = c * e - s * f;
          E[k]![q] = s * e + c * f;
        }
      }
    }
  }
  let best = 0;
  for (let i = 1; i < 4; i++) if (N[i]![i]! > N[best]![best]!) best = i;
  const [w, x, y, z] = E.map((r) => r[best]!) as [number, number, number, number];
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}

/** solves the symmetric A x = b */
function solve(A: readonly [number, number, number, number, number, number], b: V): V {
  const [a, d, e, f, g, h] = A; // a d e / d f g / e g h
  const r0: V = [a, d, e];
  const r1: V = [d, f, g];
  const r2: V = [e, g, h];
  const c = cross(r1, r2);
  const det = dot(r0, c);
  const c1 = cross(r2, r0);
  const c2 = cross(r0, r1);
  return [
    (c[0] * b[0] + c1[0] * b[1] + c2[0] * b[2]) / det,
    (c[1] * b[0] + c1[1] * b[1] + c2[1] * b[2]) / det,
    (c[2] * b[0] + c1[2] * b[1] + c2[2] * b[2]) / det,
  ];
}

interface Sample {
  t: number;
  points: readonly Point3[];
}

const at = (p: Point3): V => [p.x, p.y, p.z];
const vis = (p: Point3 | undefined): number => p?.visibility ?? (p ? 1 : 0);

/** the body at time t, between two samples */
function between(a: Sample, b: Sample, t: number): Point3[] {
  const k = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 1;
  return b.points.map((q, i) => {
    const p = a.points[i] ?? q;
    const mix = (u: number, v: number) => u + k * (v - u);
    return { x: mix(p.x, q.x), y: mix(p.y, q.y), z: mix(p.z, q.z), visibility: mix(vis(p), vis(q)) };
  });
}

/** what the turn is found from: the face and the fingers are too small and add only noise */
const BIG_PARTS = [
  POSE.leftShoulder,
  POSE.rightShoulder,
  POSE.leftElbow,
  POSE.rightElbow,
  POSE.leftWrist,
  POSE.rightWrist,
  POSE.leftHip,
  POSE.rightHip,
  POSE.leftKnee,
  POSE.rightKnee,
  POSE.leftAnkle,
  POSE.rightAnkle,
  POSE.nose,
];

export interface BodyCombiner {
  /** one camera's body at time t (undefined: none found) */
  push(camera: 0 | 1, t: number, points: readonly Point3[] | undefined): void;
  readonly state: CombineState;
  /** the newest combined body; stays until it is too old */
  body(t: number): Body3D | undefined;
  reset(): void;
}

export function createBodyCombiner(): BodyCombiner {
  const C = COMBINE;
  let samples: [Sample[], Sample[]] = [[], []];
  let doneT = -Infinity;
  // the gathered turn: sums of products, and of squares for the size
  let sums = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let sizeA = 0;
  let sizeB = 0;
  let pairs = 0;
  let lastPairT: number | undefined;
  let badSince: number | undefined;
  let agreeing = false;
  /** the lines of sight differ enough */
  let wide = false;
  let state: CombineState = "searching";
  let latest: Body3D | undefined;

  function forget(): void {
    sums = sums.map(() => [0, 0, 0]);
    sizeA = sizeB = pairs = 0;
    badSince = lastPairT = undefined;
    agreeing = wide = false;
  }

  function pair(t: number, A: readonly Point3[], B: readonly Point3[]): void {
    const shared = BIG_PARTS.filter((i) => vis(A[i]) >= C.minVisibility && vis(B[i]) >= C.minVisibility);
    if (shared.length < C.minShared) {
      state = "searching";
      return;
    }
    const centre = (P: readonly Point3[]): V => {
      let s: V = [0, 0, 0];
      for (const i of shared) s = [s[0] + P[i]!.x, s[1] + P[i]!.y, s[2] + P[i]!.z];
      return [s[0] / shared.length, s[1] / shared.length, s[2] / shared.length];
    };
    const ca = centre(A);
    const cb = centre(B);
    const rel = (P: readonly Point3[], c: V, i: number): V => [P[i]!.x - c[0], P[i]!.y - c[1], P[i]!.z - c[2]];

    const keep = lastPairT === undefined ? 1 : Math.exp(-(t - lastPairT) / C.memoryMs);
    const gather = (k: number) => {
      sums = sums.map((r) => r.map((v) => v * k));
      sizeA *= k;
      sizeB *= k;
      for (const i of shared) {
        const a = rel(A, ca, i);
        const b = rel(B, cb, i);
        for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) sums[r]![c]! += a[r]! * b[c]!;
        sizeA += dot(a, a);
        sizeB += dot(b, b);
      }
    };
    // a frame that doesn't fit (left and right swapped, someone else) doesn't spoil a settled turn
    if (pairs < C.settlePairs) gather(1);
    lastPairT = t;
    pairs++;
    if (pairs < C.settlePairs) {
      state = "searching";
      return;
    }

    let R = rotationFrom(sums);
    const size = Math.min(1.25, Math.max(0.8, Math.sqrt(sizeA / sizeB)));
    const gap = (): number => {
      let s = 0;
      for (const i of shared) {
        const a = rel(A, ca, i);
        const b = back(R, rel(B, cb, i));
        s += Math.hypot(a[0] - size * b[0], a[1] - size * b[1], a[2] - size * b[2]);
      }
      return s / shared.length;
    };
    const apart = gap();
    agreeing = apart <= (agreeing ? C.disagreeM : C.agreeM);
    if (!agreeing) {
      state = "disagree";
      badSince ??= t;
      if (t - badSince >= C.relearnMs) forget();
      return;
    }
    badSince = undefined;
    gather(keep);
    R = rotationFrom(sums);

    // the second camera's axes, as the first one sees them
    const right2 = back(R, [1, 0, 0]);
    const down2 = back(R, [0, 1, 0]);
    const sight2 = back(R, [0, 0, 1]);
    const angle = (Math.acos(Math.min(1, Math.max(-1, sight2[2]))) * 180) / Math.PI;
    if (Math.min(angle, 180 - angle) < (wide ? C.keepAngleDeg : C.minAngleDeg)) {
      wide = false;
      state = "same-side";
      return;
    }

    wide = true;

    const mean = unit([down2[0], 1 + down2[1], down2[2]]);
    let down = cross([1, 0, 0], right2);
    if (dot(down, mean) < 0) down = [-down[0], -down[1], -down[2]];
    down = Math.hypot(...down) > 0.3 ? unit(down) : mean;
    if (dot(down, mean) < Math.cos((C.maxTiltDeg * Math.PI) / 180)) down = mean;
    const x = unit(cross(down, [0, 0, 1]));
    const up: M = [x, down, cross(x, down)];

    const k = 1 - C.depthTrust;
    const points = A.map((pa, i): Point3 => {
      const pb = B[i]!;
      // half-seen points are mostly guesses: visibility counts squared
      const wa = vis(pa) ** 2 + 1e-4;
      const wb = vis(pb) ** 2 + 1e-4;
      const a = rel(A, ca, i);
      const b0 = back(R, rel(B, cb, i));
      const b: V = [size * b0[0], size * b0[1], size * b0[2]];
      const s = sight2;
      // each camera: weight w across its picture, w * depthTrust along its line of sight
      const W: [number, number, number, number, number, number] = [
        wa + wb * (1 - k * s[0] * s[0]),
        -wb * k * s[0] * s[1],
        -wb * k * s[0] * s[2],
        wa + wb * (1 - k * s[1] * s[1]),
        -wb * k * s[1] * s[2],
        wa * C.depthTrust + wb * (1 - k * s[2] * s[2]),
      ];
      const along = k * dot(s, b);
      const p = solve(W, [
        wa * a[0] + wb * (b[0] - along * s[0]),
        wa * a[1] + wb * (b[1] - along * s[1]),
        wa * C.depthTrust * a[2] + wb * (b[2] - along * s[2]),
      ]);
      const [px, py, pz] = apply(up, p);
      return { x: px, y: py, z: pz, visibility: Math.max(vis(pa), vis(pb)) };
    });
    state = "combined";
    latest = { t, points };
  }

  return {
    push(camera, t, points) {
      const own = samples[camera];
      if (!points || (own.length && !(t > own[own.length - 1]!.t))) {
        if (!points) samples[camera] = [];
        return;
      }
      const prev = own[own.length - 1];
      const now: Sample = { t, points };
      samples[camera] = [now];
      const other = samples[camera === 0 ? 1 : 0][0];
      if (!other || t - other.t > C.maxGapMs) {
        state = "searching";
        return;
      }
      // the other camera's newest body lies between this one's last two
      if (other.t <= doneT) return;
      const mine = !prev || t - prev.t > C.maxGapMs || other.t < prev.t ? undefined : between(prev, now, other.t);
      if (!mine) return;
      doneT = other.t;
      if (camera === 0) pair(other.t, mine, other.points);
      else pair(other.t, other.points, mine);
    },
    get state() {
      return state;
    },
    body: (t) => (latest && t - latest.t <= C.maxGapMs ? latest : undefined),
    reset() {
      samples = [[], []];
      doneT = -Infinity;
      state = "searching";
      latest = undefined;
      forget();
    },
  };
}
