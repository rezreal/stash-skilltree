import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { startCameras } from "../../src/checks/twoCameras.ts";
import { createWebcamTester } from "../../src/checks/webcamTest.ts";
import type { CameraSessionLike } from "../../src/checks/camera.ts";
import { PerceptionError } from "../../src/perception/errors.ts";
import { loadCameras, saveCameras } from "../../src/player/storage.ts";
import { createActionCheck } from "../../src/prompts/actionCheck.ts";
import { CAMERA_PICK, createCameraPicker } from "../../src/prompts/cameraPick.ts";
import type { NormPoint, ViewerFrame } from "../../src/prompts/types.ts";
import { pose, spec } from "../prompts/fixtures.ts";

function fake(deviceId: string) {
  const frames = new Set<(f: ViewerFrame) => void>();
  const errors = new Set<(e: PerceptionError) => void>();
  const s = {
    stopped: false,
    rates: [] as number[],
    stream: { getVideoTracks: () => [{ getSettings: () => ({ deviceId }) }] } as unknown as MediaStream,
    latest: () => null,
    onFrame: (cb: (f: ViewerFrame) => void) => (frames.add(cb), () => frames.delete(cb)),
    onError: (cb: (e: PerceptionError) => void) => (errors.add(cb), () => errors.delete(cb)),
    setRate: (hz: number) => void s.rates.push(hz),
    stop: () => void (s.stopped = true),
    frame: (t: number) => frames.forEach((cb) => cb({ t, facePresent: false, personPresent: false })),
    fail: () => errors.forEach((cb) => cb(new PerceptionError("device-busy", "gone"))),
  };
  return s satisfies CameraSessionLike;
}
const start = (s: CameraSessionLike) => async () => s;
const broken = async () => Promise.reject(new PerceptionError("device-busy", "in use"));

describe("startCameras", () => {
  it("marks the second camera's frames, sets both rates, stops both", async () => {
    const [a, b] = [fake("a"), fake("b")];
    const s = await startCameras(start(a), start(b));
    const got: unknown[] = [];
    s.onFrame((f) => got.push([f.t, f.camera]));
    a.frame(1);
    b.frame(2);
    assert.deepEqual(got, [[1, undefined], [2, 1]]);
    s.setRate(15);
    assert.deepEqual([a.rates, b.rates], [[15], [15]]);
    s.stop();
    assert.deepEqual([a.stopped, b.stopped], [true, true]);
  });

  it("goes on with the other camera when one fails, at the start or later", async () => {
    const a = fake("a");
    const one = await startCameras(start(a), broken);
    assert.equal(one.cameras!()[0]!.stream, a.stream);
    assert.equal(one.cameras!()[1]!.problem?.message, "in use");

    const [c, d] = [fake("c"), fake("d")];
    const s = await startCameras(start(c), start(d));
    const errors: string[] = [];
    s.onError((e) => errors.push(e.message));
    c.fail();
    assert.deepEqual([errors, c.stopped, s.stream === d.stream], [[], true, true]);
    d.fail();
    assert.deepEqual(errors, ["gone"]);
  });

  it("fails only when no camera starts, and refuses the same camera twice", async () => {
    await assert.rejects(startCameras(broken, broken), /in use/);
    const [a, b] = [fake("a"), fake("a")];
    const s = await startCameras(start(a), start(b));
    assert.equal(b.stopped, true);
    assert.match(s.cameras!()[1]!.problem!.message, /same camera/);
  });

  it("combines the bodies only when asked, and only while both run", async () => {
    for (const combine of [true, false]) {
      const [a, b] = [fake("a"), fake("b")];
      const s = await startCameras(start(a), start(b), { combine });
      const got: unknown[] = [];
      s.onFrame((f) => got.push(f.combine));
      a.frame(1);
      b.frame(2);
      b.fail();
      a.frame(3);
      assert.deepEqual(got, combine ? ["searching", "searching", undefined] : [undefined, undefined, undefined]);
    }
  });

  it("a single second camera counts as the only one", async () => {
    const b = fake("b");
    const s = await startCameras(undefined, start(b));
    let camera: unknown = "none";
    s.onFrame((f) => (camera = f.camera));
    b.frame(1);
    assert.equal(camera, undefined);
  });
});

describe("the clearer camera", () => {
  it("takes over only when clearly better, and not back and forth", () => {
    const p = createCameraPicker();
    let changes = 0;
    let was = 0;
    for (let t = 0; t < 10_000; t += 66) {
      p.push(0, t, 0.6 + (t % 132 ? 0.08 : -0.08));
      p.push(1, t + 30, 0.6);
      if (p.active !== was) changes++;
      was = p.active;
    }
    assert.equal(changes, 0);
    for (let t = 10_000; t < 13_000; t += 66) {
      p.push(0, t, 0.4);
      p.push(1, t + 30, 0.9);
    }
    assert.equal(p.active, 1);
    // its frames stop
    for (let t = 13_000; t < 13_100 + CAMERA_PICK.staleMs; t += 66) p.push(0, t, 0.4);
    assert.equal(p.active, 0);
  });

  const DESK = { nose: [0.5, 0.3], leftShoulder: [0.4, 0.5], rightShoulder: [0.6, 0.5] } as const;
  const lap = { ...DESK, leftHip: [0.45, 0.8], rightHip: [0.55, 0.8], leftWrist: [0.62, 0.7] } as const;
  const stroking = (t: number): NormPoint[] => pose({ ...lap, rightWrist: [0.5, 0.82 + 0.05 * Math.sin((4 * Math.PI * t) / 1000)] });
  const frame = (t: number, p: NormPoint[], camera?: 1): ViewerFrame => ({ t, facePresent: true, personPresent: true, pose: p, aspect: 4 / 3, ...(camera ? { camera } : {}) });

  it("a stroke only the second camera sees passes; resting in both never does", () => {
    const run = (second: (t: number) => NormPoint[]) => {
      const c = createActionCheck(spec({ check: "action", action: "stroking", holdSec: 2 }));
      for (let t = 0; t < 5000; t += 66) {
        c.push(frame(t, pose(DESK))); // the lap is out of the first picture
        c.push(frame(t + 30, second(t + 30), 1));
      }
      return c;
    };
    const c = run(stroking);
    assert.equal(c.result().passed, true);
    assert.equal(c.live().camera, 1);
    const rest = run(() => pose({ ...lap, rightWrist: [0.4, 0.82] }));
    assert.equal(rest.result().passed, false);
  });

  it("hands off doesn't pass on a camera that sees less while the other sees stroking", () => {
    const c = createActionCheck(spec({ check: "action", action: "hands_off", holdSec: 2 }));
    for (let t = 0; t < 5000; t += 66) {
      c.push(frame(t, pose({ ...DESK, leftHip: [0.45, 0.8, 0.5], rightHip: [0.55, 0.8, 0.5], rightWrist: [0.4, 0.82, 0.35] })));
      c.push(frame(t + 30, stroking(t + 30), 1));
    }
    assert.equal(c.live().camera, 1);
    assert.equal(c.live().state, "out");
  });

  it("the test page names the camera and each rate", () => {
    const t = createWebcamTester();
    let now = 0;
    for (; now < 3000; now += 66) {
      t.push(frame(now, pose(DESK)));
      if (now % 132 === 0) t.push(frame(now + 30, stroking(now + 30), 1));
    }
    assert.equal(t.row("hands_off", now).camera, 1);
    const [a, b] = t.basis(now).rates;
    assert.ok(Math.abs(a! - 15.15) < 0.1 && Math.abs(b! - 7.58) < 0.1, `${a} ${b}`);
    assert.equal(t.basis(now).rate, b);
  });
});

describe("the choice of cameras", () => {
  it("defaults to one, remembers two, and never has none", () => {
    let text: string | null = null;
    const store = { getItem: () => text, setItem: (_: string, v: string) => void (text = v), removeItem: () => void (text = null) };
    assert.deepEqual(loadCameras(store), { first: { on: true }, second: { on: false } });
    const two = { first: { on: false, id: "a" }, second: { on: true, id: "b" } };
    saveCameras(two, store);
    assert.deepEqual(loadCameras(store), two);
    saveCameras({ ...two, combine: false }, store);
    assert.equal(loadCameras(store).combine, false);
    saveCameras({ first: { on: false }, second: { on: false } }, store);
    assert.equal(loadCameras(store).first.on, true);
    text = "{";
    assert.equal(loadCameras(store).first.on, true);
  });
});
