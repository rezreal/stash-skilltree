// A simulated person seen by two webcams the way MediaPipe reports it: points
// in the picture, and a guess in metres that wobbles and flattens depth.
import { createViewerFrameMapper, type ViewerFrameMapper } from "../../src/perception/viewerFrame.ts";
import { createBodyCombiner } from "../../src/perception/combine.ts";
import { POSE } from "../../src/prompts/types.ts";
import type { Body3D, CombineState, ViewerFrame } from "../../src/prompts/types.ts";

export type P3 = [number, number, number];
export type Person = Partial<Record<keyof typeof POSE, P3>>;

/** metres; facing the first camera: x to the person's left, y down, z away from the camera */
export const SITTING: Person = {
  nose: [0, -0.75, -0.12],
  leftEye: [0.03, -0.79, -0.1],
  rightEye: [-0.03, -0.79, -0.1],
  leftEar: [0.07, -0.77, 0],
  rightEar: [-0.07, -0.77, 0],
  mouthLeft: [0.02, -0.7, -0.1],
  mouthRight: [-0.02, -0.7, -0.1],
  leftShoulder: [0.18, -0.52, 0],
  rightShoulder: [-0.18, -0.52, 0],
  leftElbow: [0.32, -0.26, -0.02],
  rightElbow: [-0.32, -0.26, -0.02],
  leftWrist: [0.4, -0.05, -0.15],
  rightWrist: [-0.4, -0.05, -0.15],
  leftHip: [0.11, 0, 0],
  rightHip: [-0.11, 0, 0],
  leftKnee: [0.16, 0.05, -0.42],
  rightKnee: [-0.16, 0.05, -0.42],
  leftAnkle: [0.16, 0.45, -0.4],
  rightAnkle: [-0.16, 0.45, -0.4],
};

export interface Camera {
  /** degrees around the person: 0 in front, 90 at the person's left */
  yaw: number;
  /** tilted down */
  pitch: number;
  /** pose points it can't see */
  hidden?: (keyof typeof POSE)[];
}

export function random(seed: number): () => number {
  let s = seed;
  const u = () => ((s = (s * 16807) % 2147483647) - 1) / 2147483646;
  return () => Math.sqrt(-2 * Math.log(u() || 1e-9)) * Math.cos(2 * Math.PI * u());
}

const rad = (d: number) => (d * Math.PI) / 180;

function toCamera([x, y, z]: P3, c: Camera): P3 {
  const [cy, sy] = [Math.cos(rad(c.yaw)), Math.sin(rad(c.yaw))];
  const x1 = cy * x + sy * z;
  const z1 = -sy * x + cy * z;
  const [cp, sp] = [Math.cos(rad(c.pitch)), Math.sin(rad(c.pitch))];
  return [x1, cp * y - sp * z1, sp * y + cp * z1];
}

export interface Noise {
  across: number;
  depth: number;
  /** the guess shows this share of the real depth */
  flat: number;
}
export const NOISE: Noise = { across: 0.012, depth: 0.05, flat: 0.8 };

function look(mapper: ViewerFrameMapper, t: number, who: Person, c: Camera, n: Noise, r: () => number): ViewerFrame {
  const world = Array.from({ length: 33 }, () => ({ x: 0, y: 0, z: 0, visibility: 0 }));
  const flat = world.map((p) => ({ ...p }));
  for (const [name, p] of Object.entries(who) as [keyof typeof POSE, P3][]) {
    const [x, y, z] = toCamera(p, c);
    const i = POSE[name];
    const visibility = c.hidden?.includes(name) ? 0.1 : 0.95;
    const [dx, dy] = [n.across * r(), n.across * r()];
    world[i] = { x: x + dx, y: y + dy, z: n.flat * z + n.depth * r(), visibility };
    flat[i] = { x: 0.5 + ((x + dx) * 0.6) / (4 / 3), y: 0.6 + (y + dy) * 0.6, z: 0, visibility };
  }
  return mapper.map(t, { poses: [flat], worldPoses: [world], aspect: 4 / 3 });
}

/** frames of both cameras, in the order they arrive, combined like twoCameras.ts does */
export function* watch(who: (t: number) => Person, cams: [Camera, Camera], opts: { ms: number; hz?: number; noise?: Noise; from?: number }): Generator<ViewerFrame & { state: CombineState; joined: Body3D | undefined }> {
  const step = 1000 / (opts.hz ?? 15);
  const r = random(7);
  const mappers = [createViewerFrameMapper(), createViewerFrameMapper()] as const;
  const combiner = createBodyCombiner();
  for (let t = opts.from ?? 0; t < opts.ms; t += step) {
    for (const camera of [0, 1] as const) {
      const at = t + camera * step * 0.4;
      const f = look(mappers[camera], at, who(at), cams[camera], opts.noise ?? NOISE, r);
      combiner.push(camera, at, f.world);
      const joined = combiner.body(at);
      f.combine = combiner.state;
      if (camera) f.camera = 1;
      if (joined) f.body = joined;
      yield Object.assign(f, { state: combiner.state, joined });
    }
  }
}
