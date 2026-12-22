import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createContext, runInContext } from "node:vm";
import { startDetector, startWorkerDetector, workerSource, type FromWorker, type ModelSetup, type ToWorker, type WorkerLike } from "../../src/perception/engine.ts";

const URLS: ModelSetup = {
  bundle: "b.js",
  wasm: "w",
  face: { model: "f", count: 1, full: true },
  pose: { model: "p", count: 1 },
  hands: { model: "h", count: 2, later: true },
};
const NO_HANDS = { face: true, pose: true, hands: false };
const ALL = { face: true, pose: true, hands: true };

/** a stand-in for MediaPipe; `broken` delegates can't create models */
function fakeLib(broken: string[] = []) {
  const closed: string[] = [];
  const model = (name: string, out: unknown) => ({
    createFromOptions: async (_: unknown, o: { baseOptions: { delegate: string } }) => {
      if (broken.includes(o.baseOptions.delegate)) throw new Error(`no ${o.baseOptions.delegate}`);
      return { detectForVideo: (image: { bad?: boolean }) => { if (image.bad) throw new Error("bad picture"); return out; }, close: () => void closed.push(name) };
    },
  });
  return {
    closed,
    FilesetResolver: { forVisionTasks: async () => ({}) },
    FaceLandmarker: model("face", { faceLandmarks: [[{ x: 0.5, y: 0.5, z: 0 }]], faceBlendshapes: [{ headIndex: 0, categories: [{ index: 1, displayName: "", categoryName: "jawOpen", score: 0.4 }] }], facialTransformationMatrixes: [] }),
    PoseLandmarker: model("pose", { landmarks: [[{ x: 1, y: 2 }]], worldLandmarks: [[{ x: 1, y: 2, z: 3 }]] }),
    HandLandmarker: model("hands", { landmarks: [[{ x: 9, y: 9 }]] }),
  };
}

/** the worker's real source in a scope that has nothing of this module's */
function sandbox(lib: unknown = fakeLib()) {
  const loaded: string[] = [];
  const self: Record<string, unknown> = {};
  const w: WorkerLike & { stopped: boolean } = {
    stopped: false,
    onmessage: null,
    onerror: null,
    postMessage: (m: ToWorker) => queueMicrotask(() => (self.onmessage as (e: { data: ToWorker }) => void)({ data: m })),
    terminate: () => void (w.stopped = true),
  };
  self.importScripts = (u: string) => {
    loaded.push(u);
    self.Vision = lib;
  };
  self.postMessage = (m: FromWorker) => queueMicrotask(() => !w.stopped && w.onmessage?.({ data: structuredClone(m) }));
  runInContext(workerSource(), createContext({ self, console: { warn() {} } }));
  return { w, loaded };
}
const picture = (bad = false) => {
  const p = { bad, closed: false, close: () => void (p.closed = true) };
  return p;
};
const video = {} as HTMLVideoElement;
const tick = () => new Promise((r) => setTimeout(r, 5));

describe("the detection worker", () => {
  it("runs from its source alone, loads the library, and sends back what the mapper needs", async () => {
    const s = sandbox();
    const p = picture();
    const d = await startWorkerDetector(URLS, { open: () => s.w, grab: async () => p as unknown as ImageBitmap });
    assert.deepEqual([d.where, d.delegates, s.loaded], ["worker", { face: "GPU", pose: "GPU" }, ["b.js"]]);
    const r = await d.detect(video, 1, NO_HANDS);
    assert.equal(r.blendshapes![0]!.categories[0]!.score, 0.4);
    assert.equal(r.worldPoses![0]![0]!.z, 3);
    assert.equal(r.hands, undefined);
    assert.equal(p.closed, true, "the picture is freed");
    // the hand model loads on the first request
    assert.equal((await d.detect(video, 2, ALL)).hands, undefined);
    await tick();
    assert.equal((await d.detect(video, 3, ALL)).hands!.length, 1);
    d.close();
    assert.equal(s.w.stopped, true);
    await assert.rejects(d.detect(video, 4, NO_HANDS), /closed/);
  });

  it("creates and runs only the parts asked for", async () => {
    // the video's setup: hands from the start, no blendshapes
    const setup: ModelSetup = { bundle: "b.js", wasm: "w", pose: { model: "p", count: 2 }, hands: { model: "h", count: 4 } };
    const d = await startWorkerDetector(setup, { open: () => sandbox().w, grab: async () => picture() as unknown as ImageBitmap });
    assert.deepEqual(d.delegates, { pose: "GPU", hands: "GPU" });
    const r = await d.detect(video, 1, ALL);
    assert.deepEqual([r.faces, r.blendshapes, r.poses!.length, r.hands!.length], [undefined, undefined, 1, 1]);
    const poseOnly = await d.detect(video, 2, { face: false, pose: true, hands: false });
    assert.deepEqual([poseOnly.poses!.length, poseOnly.hands], [1, undefined]);
    d.close();
  });

  it("a spare model looks only when the other one finds nobody", async () => {
    for (const [seen, runs] of [[true, false], [false, true]] as const) {
      const lib = fakeLib();
      const points = Array.from({ length: 33 }, () => ({ x: 0.5, y: 0.5, visibility: seen ? 0.9 : 0.1 }));
      lib.PoseLandmarker = {
        createFromOptions: async () => ({ detectForVideo: () => ({ landmarks: [points], worldLandmarks: [] }), close() {} }),
      } as unknown as typeof lib.PoseLandmarker;
      const d = await startWorkerDetector(URLS, { open: () => sandbox(lib).w, grab: async () => picture() as unknown as ImageBitmap });
      assert.equal((await d.detect(video, 1, { face: "spare", pose: true, hands: false })).faces !== undefined, runs, "a body half out of the picture isn't enough");
      // the face is always found here
      assert.equal((await d.detect(video, 2, { face: true, pose: "spare", hands: false })).poses, undefined);
      d.close();
    }
  });

  it("falls back to the CPU inside the worker", async () => {
    const d = await startWorkerDetector(URLS, { open: () => sandbox(fakeLib(["GPU"])).w });
    assert.deepEqual(d.delegates, { face: "CPU", pose: "CPU" });
    d.close();
  });

  it("a picture that fails is one failure, not the end", async () => {
    let bad = true;
    const d = await startWorkerDetector(URLS, { open: () => sandbox().w, grab: async () => picture(bad) as unknown as ImageBitmap });
    await assert.rejects(d.detect(video, 1, NO_HANDS), /bad picture/);
    bad = false;
    assert.equal((await d.detect(video, 2, NO_HANDS)).poses!.length, 1);
    d.close();
  });

  it("rejects when the models or the worker fail, or nothing answers", async () => {
    const s = sandbox(fakeLib(["GPU", "CPU"]));
    await assert.rejects(startWorkerDetector(URLS, { open: () => s.w }), /no CPU/);
    assert.equal(s.w.stopped, true);
    const silent = (): WorkerLike => ({ postMessage() {}, terminate() {}, onmessage: null, onerror: null });
    await assert.rejects(startWorkerDetector(URLS, { open: silent, startMs: 10 }), /in time/);
    await assert.rejects(startWorkerDetector(URLS, { open: () => { throw new Error("blocked"); } }), /blocked/);
  });

  it("a worker that hangs or crashes later ends the waiting picture", async () => {
    for (const how of ["hang", "crash"]) {
      const s = sandbox();
      const d = await startWorkerDetector(URLS, { open: () => s.w, grab: async () => picture() as unknown as ImageBitmap, frameMs: 20 });
      await d.detect(video, 0, NO_HANDS); // the first may take longer
      s.w.postMessage = () => void (how === "crash" && s.w.onerror?.({ message: "out of memory" }));
      await assert.rejects(d.detect(video, 1, NO_HANDS), how === "crash" ? /out of memory/ : /doesn't answer/);
      assert.equal(s.w.stopped, true);
    }
  });

  it("runs on the page where a worker can't start", async () => {
    const lib = fakeLib();
    const d = await startDetector(async () => lib as never, URLS);
    assert.equal(d.where, "page");
    assert.equal((await d.detect(video, 1, NO_HANDS)).faces!.length, 1);
    d.close();
    assert.deepEqual(lib.closed, ["face", "pose"]);
  });
});
