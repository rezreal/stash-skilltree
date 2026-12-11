// Fake WebXR data: a seated viewer, eyes 1.2 m above the floor, looking
// down -Z, hands at the lap unless moved.
import type { Quat, Vec3 } from "../../src/gaze/xrMath.ts";
import type { XRBodySnapshot, XRHandJoints, XRHeadPose } from "../../src/prompts/xrBody.ts";

export const EYES: Vec3 = { x: 0, y: 1.2, z: 0 };
export const IDENT: Quat = { x: 0, y: 0, z: 0, w: 1 };

/** rotation of `deg` about the unit axis */
export function quat(axis: Vec3, deg: number): Quat {
  const h = (deg * Math.PI) / 360;
  return { x: axis.x * Math.sin(h), y: axis.y * Math.sin(h), z: axis.z * Math.sin(h), w: Math.cos(h) };
}
export const X: Vec3 = { x: 1, y: 0, z: 0 };
export const Y: Vec3 = { x: 0, y: 1, z: 0 };

/** pitch (up positive) then yaw (left positive) */
export function headAt(pitchDeg = 0, yawDeg = 0, position: Vec3 = EYES): XRHeadPose {
  const p = quat(X, pitchDeg);
  const y = quat(Y, yawDeg);
  // q = yaw * pitch
  const q: Quat = {
    w: y.w * p.w - y.x * p.x - y.y * p.y - y.z * p.z,
    x: y.w * p.x + y.x * p.w + y.y * p.z - y.z * p.y,
    y: y.w * p.y - y.x * p.z + y.y * p.w + y.z * p.x,
    z: y.w * p.z + y.x * p.y - y.y * p.x + y.z * p.w,
  };
  return { position, orientation: q };
}

/** a hand with every joint around `wrist` (palm 8 cm further, tips 17 cm) along `dir` */
export function hand(wrist: Vec3, dir: Vec3 = { x: 0, y: 0, z: -1 }): XRHandJoints {
  const at = (k: number): Vec3 => ({ x: wrist.x + dir.x * k, y: wrist.y + dir.y * k, z: wrist.z + dir.z * k });
  return { wrist, palm: at(0.08), thumbTip: at(0.12), indexTip: at(0.17), middleTip: at(0.18) };
}

export const LAP_L: Vec3 = { x: -0.15, y: 0.6, z: -0.3 };
export const LAP_R: Vec3 = { x: 0.15, y: 0.6, z: -0.3 };

export function snap(t: number, over: Partial<XRBodySnapshot> = {}): XRBodySnapshot {
  return { t, head: headAt(), left: hand(LAP_L), right: hand(LAP_R), ...over };
}
