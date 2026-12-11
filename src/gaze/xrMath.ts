// Geometry for head gaze in a headset (src/gaze/webxr.ts). Pure, no DOM, no
// WebXR types: poses come in as plain position + quaternion.
//
// Conventions (WebXR's): right-handed, metres, +Y up, a pose looks down its
// local -Z axis. The virtual screen is a rectangle in the same reference
// space: `origin` is its CENTRE, `right` and `up` point along its width and
// height (normalised here, so they need not be unit length), and it faces
// the viewer along right × up.

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface Quat {
  x: number;
  y: number;
  z: number;
  w: number;
}

/** The screen plane the gaze is intersected with, in the XR reference space. */
export interface XRScreenPlane {
  /** centre of the screen */
  origin: Vec3;
  /** along the screen's width, left -> right */
  right: Vec3;
  /** along the screen's height, bottom -> top */
  up: Vec3;
  widthM: number;
  heightM: number;
}

export interface Ray {
  origin: Vec3;
  /** need not be unit length */
  dir: Vec3;
}

export const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
export const add = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x + b.x, y: a.y + b.y, z: a.z + b.z });
export const scale = (a: Vec3, k: number): Vec3 => ({ x: a.x * k, y: a.y * k, z: a.z * k });
export const dot = (a: Vec3, b: Vec3): number => a.x * b.x + a.y * b.y + a.z * b.z;
export const cross = (a: Vec3, b: Vec3): Vec3 => ({
  x: a.y * b.z - a.z * b.y,
  y: a.z * b.x - a.x * b.z,
  z: a.x * b.y - a.y * b.x,
});
export const length = (a: Vec3): number => Math.hypot(a.x, a.y, a.z);

export function normalize(a: Vec3): Vec3 | undefined {
  const l = length(a);
  return l > 1e-12 && Number.isFinite(l) ? scale(a, 1 / l) : undefined;
}

/** v rotated by the unit quaternion q */
export function rotate(q: Quat, v: Vec3): Vec3 {
  // t = 2 q.xyz × v; v' = v + w t + q.xyz × t
  const u = { x: q.x, y: q.y, z: q.z };
  const t = scale(cross(u, v), 2);
  return add(add(v, scale(t, q.w)), cross(u, t));
}

/** The forward ray (local -Z) of a pose. */
export function poseRay(position: Vec3, orientation: Quat): Ray {
  return { origin: position, dir: rotate(orientation, { x: 0, y: 0, z: -1 }) };
}

function finiteVec(v: Vec3 | undefined): v is Vec3 {
  return v !== undefined && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z);
}

export type PlaneHit =
  | {
      hit: true;
      /** 0 = left edge, 1 = right edge (outside the screen beyond 0..1) */
      u: number;
      /** 0 = top edge, 1 = bottom edge (screen order, like CSS y) */
      v: number;
      /** ray parameter, metres when dir is unit length */
      distance: number;
    }
  | { hit: false; reason: "parallel" | "behind" | "degenerate" };

/**
 * Intersects the ray with the screen's plane (not just the rectangle).
 * u/v are in screen units, top-left origin, so a hit on the rectangle has
 * both in [0,1].
 */
export function intersectScreen(ray: Ray, screen: XRScreenPlane): PlaneHit {
  const right = normalize(screen.right);
  const up = normalize(screen.up);
  const dir = normalize(ray.dir);
  if (
    !right ||
    !up ||
    !dir ||
    !finiteVec(ray.origin) ||
    !finiteVec(screen.origin) ||
    !(screen.widthM > 0) ||
    !(screen.heightM > 0)
  ) {
    return { hit: false, reason: "degenerate" };
  }
  const normal = normalize(cross(right, up));
  if (!normal) return { hit: false, reason: "degenerate" };
  const denom = dot(dir, normal);
  if (Math.abs(denom) < 1e-6) return { hit: false, reason: "parallel" };
  const t = dot(sub(screen.origin, ray.origin), normal) / denom;
  if (!(t > 0)) return { hit: false, reason: "behind" };
  const local = sub(add(ray.origin, scale(dir, t)), screen.origin);
  return {
    hit: true,
    u: 0.5 + dot(local, right) / screen.widthM,
    v: 0.5 - dot(local, up) / screen.heightM,
    distance: t,
  };
}

// --- deviceorientation (fullscreen fallback) -----------------------------------------

const DEG = Math.PI / 180;

/**
 * Row-major 3x3 rotation from a DeviceOrientationEvent's alpha/beta/gamma
 * (degrees, intrinsic Z-X'-Y'' per the spec), optionally followed by the
 * screen orientation angle (screen.orientation.angle) so the frame is the
 * SCREEN's, not the device's natural one.
 */
export function orientationMatrix(alpha: number, beta: number, gamma: number, screenAngle = 0): number[] {
  const a = alpha * DEG, b = beta * DEG, g = gamma * DEG;
  const ca = Math.cos(a), sa = Math.sin(a);
  const cb = Math.cos(b), sb = Math.sin(b);
  const cg = Math.cos(g), sg = Math.sin(g);
  // Rz(a) * Rx(b) * Ry(g)
  const m = [
    ca * cg - sa * sb * sg, -sa * cb, ca * sg + sa * sb * cg,
    sa * cg + ca * sb * sg, ca * cb, sa * sg - ca * sb * cg,
    -cb * sg, sb, cb * cg,
  ];
  if (!screenAngle) return m;
  // the screen is rotated by `screenAngle` counter-clockwise relative to the
  // device's natural orientation: post-multiply Rz(-screenAngle)
  const s = -screenAngle * DEG;
  const cs = Math.cos(s), ss = Math.sin(s);
  return [
    m[0]! * cs + m[1]! * ss, -m[0]! * ss + m[1]! * cs, m[2]!,
    m[3]! * cs + m[4]! * ss, -m[3]! * ss + m[4]! * cs, m[5]!,
    m[6]! * cs + m[7]! * ss, -m[6]! * ss + m[7]! * cs, m[8]!,
  ];
}

/**
 * Where the current view direction points, as yaw (right positive) and
 * pitch (up positive) in radians, relative to a reference orientation
 * (both row-major matrices from orientationMatrix). The view direction is
 * the screen's -Z (out of the back of a phone, forward out of a headset).
 */
export function relativeYawPitch(reference: number[], current: number[]): { yaw: number; pitch: number } {
  // forward of `current`, expressed in `reference`'s frame: R0^T * R * (0,0,-1)
  const f = { x: -current[2]!, y: -current[5]!, z: -current[8]! }; // world
  const r = reference;
  const lx = r[0]! * f.x + r[3]! * f.y + r[6]! * f.z;
  const ly = r[1]! * f.x + r[4]! * f.y + r[7]! * f.z;
  const lz = r[2]! * f.x + r[5]! * f.y + r[8]! * f.z;
  return { yaw: Math.atan2(lx, -lz), pitch: Math.atan2(ly, Math.hypot(lx, lz)) };
}

/**
 * A view direction (relative to the screen's centre) on a flat screen that
 * spans hFovDeg × vFovDeg of the view: u/v as in intersectScreen (0..1 on
 * the screen, top-left origin). Directions 90° or more off are undefined.
 */
export function yawPitchToScreen(yaw: number, pitch: number, hFovDeg: number, vFovDeg: number): { u: number; v: number } | undefined {
  if (Math.abs(yaw) >= Math.PI / 2 || Math.abs(pitch) >= Math.PI / 2) return undefined;
  const th = Math.tan((hFovDeg * DEG) / 2);
  const tv = Math.tan((vFovDeg * DEG) / 2);
  if (!(th > 0) || !(tv > 0)) return undefined;
  // a flat plane at distance 1: x = tan(yaw), y = tan(pitch) / cos(yaw)
  const x = Math.tan(yaw);
  const y = Math.tan(pitch) / Math.cos(yaw);
  return { u: 0.5 + x / (2 * th), v: 0.5 - y / (2 * tv) };
}
