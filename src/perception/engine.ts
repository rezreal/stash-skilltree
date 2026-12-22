// MediaPipe's models behind one small interface, for the webcam and for the
// person in the video, run in a worker of their own or, where that can't
// start, on the page.
//
// The worker comes from a blob: URL made of these functions' own source
// (stash's CSP allows only blob: workers; vosk-browser does the same), so
// createModels and serveModels must not use anything from outside their own
// body: no imports, no module constants. test/perception/engine.test.ts
// runs their source on its own. Blob workers keep the page's origin and CSP:
// MediaPipe's script and wasm load with importScripts and fetch, same-origin.
//
// Each camera and the video have a worker each, so they are analysed side by side.

import type * as MP from "@mediapipe/tasks-vision";
import { ASSETS, assetUrl } from "./assets.ts";
import { PerceptionError } from "./errors.ts";
import type { ViewerResults } from "./viewerFrame.ts";
import type { Delegate } from "./vision.ts";

type VisionLib = Pick<typeof MP, "FilesetResolver" | "FaceLandmarker" | "PoseLandmarker" | "HandLandmarker">;

/** Which models to create. */
export interface ModelSetup {
  bundle: string;
  wasm: string;
  /** full: also blendshapes and the head's matrix */
  face?: { model: string; count: number; full?: boolean };
  pose?: { model: string; count: number };
  /** later: create it on the first picture that wants hands (none in the results until then) */
  hands?: { model: string; count: number; later?: boolean };
}

/** Which of the created models to run on a picture; "spare": only when the other one finds nobody. */
export interface Parts {
  face: boolean | "spare";
  pose: boolean | "spare";
  hands: boolean;
}

export interface ModelDelegates {
  face?: Delegate;
  pose?: Delegate;
  hands?: Delegate;
}

/** What a picture is analysed from; VIDEO mode wants strictly increasing stamps. */
export interface Models {
  readonly delegates: ModelDelegates;
  detect(image: TexImageSource, stamp: number, parts: Parts): ViewerResults;
  close(): void;
}

/** Self-contained (see the top): creates the models on the GPU, else on the CPU. */
export async function createModels(lib: VisionLib, setup: ModelSetup, gpu: boolean): Promise<Models> {
  const fileset = await lib.FilesetResolver.forVisionTasks(setup.wasm);
  const delegates: ModelDelegates = {};
  let preferGpu = gpu;
  let closed = false;
  const tasks: { close(): void }[] = [];
  const closeAll = (): void => {
    closed = true;
    for (const t of tasks.splice(0)) {
      try {
        t.close();
      } catch {
        // already closed
      }
    }
  };
  const create = async <T extends { close(): void }>(name: "face" | "pose" | "hands", make: (delegate: "GPU" | "CPU") => Promise<T>): Promise<T> => {
    let task: T | undefined;
    if (preferGpu) {
      try {
        task = await make("GPU");
      } catch (err) {
        console.warn(`[skilltree] ${name}: GPU delegate failed, using CPU`, err);
        preferGpu = false;
      }
    }
    delegates[name] = task ? "GPU" : "CPU";
    task ??= await make("CPU");
    if (closed) task.close();
    else tasks.push(task);
    return task;
  };
  const makeHands = (h: { model: string; count: number }) =>
    create("hands", (delegate) =>
      lib.HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: h.model, delegate }, runningMode: "VIDEO", numHands: h.count }),
    );
  let face: MP.FaceLandmarker | undefined;
  let pose: MP.PoseLandmarker | undefined;
  let hands: MP.HandLandmarker | undefined;
  try {
    const f = setup.face;
    if (f) {
      face = await create("face", (delegate) =>
        lib.FaceLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: f.model, delegate },
          runningMode: "VIDEO",
          numFaces: f.count,
          outputFaceBlendshapes: !!f.full,
          outputFacialTransformationMatrixes: !!f.full,
        }),
      );
    }
    const p = setup.pose;
    if (p) {
      pose = await create("pose", (delegate) =>
        lib.PoseLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: p.model, delegate }, runningMode: "VIDEO", numPoses: p.count }),
      );
    }
    if (setup.hands && !setup.hands.later) hands = await makeHands(setup.hands);
  } catch (err) {
    closeAll();
    throw err;
  }
  let asked = false;
  return {
    delegates,
    detect(image, stamp, parts) {
      if (parts.hands && !hands && !asked && setup.hands) {
        asked = true;
        makeHands(setup.hands).then(
          (h) => void (hands = h),
          (err: unknown) => console.warn("[skilltree] hand model failed", err),
        );
      }
      let f = parts.face === true ? face?.detectForVideo(image, stamp) : undefined;
      let p = parts.pose === true ? pose?.detectForVideo(image, stamp) : undefined;
      // a body counts as viewerFrame.ts personPresent has it: 8 points at visibility 0.5
      const body = (p?.landmarks[0]?.filter((l) => l.visibility >= 0.5).length ?? 0) >= 8;
      if (parts.face === "spare" && !body) f = face?.detectForVideo(image, stamp);
      if (parts.pose === "spare" && !f?.faceLandmarks.length) p = pose?.detectForVideo(image, stamp);
      const h = parts.hands ? hands?.detectForVideo(image, stamp) : undefined;
      // only what the mappers read: the rest would be copied to the page for nothing
      return {
        ...(f ? { faces: f.faceLandmarks } : {}),
        ...(f && setup.face?.full
          ? {
              blendshapes: f.faceBlendshapes.map((b) => ({ categories: b.categories.map((c) => ({ categoryName: c.categoryName, score: c.score })) })),
              matrices: f.facialTransformationMatrixes.map((m) => ({ data: m.data })),
            }
          : {}),
        ...(p ? { poses: p.landmarks, worldPoses: p.worldLandmarks } : {}),
        ...(h ? { hands: h.landmarks } : {}),
      };
    },
    close: closeAll,
  };
}

export type ToWorker = { type: "start"; setup: ModelSetup; gpu: boolean } | { type: "frame"; image: ImageBitmap; stamp: number; parts: Parts };
export type FromWorker =
  | { type: "ready"; delegates: ModelDelegates }
  | { type: "failed"; message: string }
  | { type: "results"; results: ViewerResults }
  | { type: "error"; message: string };

export interface WorkerScope {
  importScripts(url: string): void;
  postMessage(m: FromWorker): void;
  onmessage: ((e: { data: ToWorker }) => void) | null;
  Vision?: VisionLib;
}

/** Self-contained (see the top): the worker's side. */
export function serveModels(scope: WorkerScope, make: typeof createModels): void {
  let models: Models | undefined;
  scope.onmessage = ({ data: m }) => {
    if (m.type === "start") {
      const start = async (): Promise<void> => {
        scope.importScripts(m.setup.bundle);
        models = await make(scope.Vision!, m.setup, m.gpu);
        scope.postMessage({ type: "ready", delegates: models.delegates });
      };
      start().catch((err: unknown) => scope.postMessage({ type: "failed", message: String(err) }));
      return;
    }
    try {
      scope.postMessage({ type: "results", results: models!.detect(m.image, m.stamp, m.parts) });
    } catch (err) {
      scope.postMessage({ type: "error", message: String(err) });
    } finally {
      m.image.close();
    }
  };
}

export const workerSource = (): string => `"use strict";(${serveModels.toString()})(self, ${createModels.toString()});`;

/** Where MediaPipe itself is. */
export function libUrls(baseUrl?: string): Pick<ModelSetup, "bundle" | "wasm"> {
  // wasm without a trailing slash: MediaPipe appends "/vision_wasm_internal.js"
  return { bundle: assetUrl(ASSETS.visionBundle, baseUrl), wasm: assetUrl(ASSETS.visionWasm, baseUrl) };
}

/** The webcam: one person close to the camera. */
export function webcamSetup(baseUrl?: string): ModelSetup {
  return {
    ...libUrls(baseUrl),
    face: { model: assetUrl(ASSETS.faceModel, baseUrl), count: 1, full: true },
    pose: { model: assetUrl(ASSETS.poseLiteModel, baseUrl), count: 1 },
    hands: { model: assetUrl(ASSETS.handModel, baseUrl), count: 2, later: true },
  };
}

/**
 * The clip: up to two people, often small, partly turned or lying down, and
 * targets like hips and feet need the better keypoints of the full pose model.
 */
export function videoSetup(parts: Parts, baseUrl?: string): ModelSetup {
  return {
    ...libUrls(baseUrl),
    ...(parts.face ? { face: { model: assetUrl(ASSETS.faceModel, baseUrl), count: 2 } } : {}),
    ...(parts.pose ? { pose: { model: assetUrl(ASSETS.poseFullModel, baseUrl), count: 2 } } : {}),
    ...(parts.hands ? { hands: { model: assetUrl(ASSETS.handModel, baseUrl), count: 4 } } : {}),
  };
}

/** a video, or a canvas to warm up with */
export type Picture = HTMLVideoElement | HTMLCanvasElement;

/** Runs the models somewhere; one picture at a time. */
export interface Detector {
  readonly delegates: ModelDelegates;
  readonly where: "worker" | "page";
  detect(picture: Picture, stamp: number, parts: Parts): Promise<ViewerResults>;
  close(): void;
}

export interface WorkerLike {
  postMessage(m: ToWorker, transfer?: Transferable[]): void;
  terminate(): void;
  onmessage: ((e: { data: FromWorker }) => void) | null;
  onerror: ((e: { message?: string }) => void) | null;
}

/** a worker that says nothing for this long while starting is given up, ms (the models are 10 MB, possibly over a slow network) */
export const WORKER_START_MS = 60_000;
/** ... and this long for one picture; the first ones (and the first with hands) may take as long as the start, since the graphics card prepares the models then */
export const WORKER_FRAME_MS = 10_000;

function openWorker(): WorkerLike {
  const url = URL.createObjectURL(new Blob([workerSource()], { type: "text/javascript" }));
  try {
    return new Worker(url, { name: "skilltree-detection" }) as unknown as WorkerLike;
  } finally {
    // the worker has its source by reference already; give slow starters time
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** The models in a worker of their own. Rejects when it can't start. */
export function startWorkerDetector(
  setup: ModelSetup,
  opts: { open?: () => WorkerLike; grab?: (picture: Picture) => Promise<ImageBitmap>; startMs?: number; frameMs?: number; gpu?: boolean } = {},
): Promise<Detector> {
  const grab = opts.grab ?? ((p: Picture) => createImageBitmap(p));
  return new Promise((resolve, reject) => {
    const worker = (opts.open ?? openWorker)();
    let dead: Error | undefined;
    let warm = false;
    let handsWarm = false;
    let waiting: { resolve(r: ViewerResults): void; reject(e: Error): void; timer: ReturnType<typeof setTimeout> } | undefined;
    const settle = (): typeof waiting => {
      const w = waiting;
      waiting = undefined;
      if (w) clearTimeout(w.timer);
      return w;
    };
    const die = (e: Error): void => {
      if (dead) return;
      dead = e;
      clearTimeout(starting);
      worker.terminate();
      settle()?.reject(e);
      reject(e); // no effect once it had started
    };
    const starting = setTimeout(() => die(new Error("the detection worker didn't start in time")), opts.startMs ?? WORKER_START_MS);
    worker.onerror = (e) => die(new Error(`the detection worker stopped: ${e.message ?? "unknown error"}`));
    worker.onmessage = ({ data: m }) => {
      switch (m.type) {
        case "failed":
          die(new Error(m.message));
          break;
        case "ready":
          clearTimeout(starting);
          resolve({
            delegates: m.delegates,
            where: "worker",
            async detect(picture, stamp, parts) {
              if (dead) throw dead;
              const image = await grab(picture);
              if (dead) {
                image.close();
                throw dead;
              }
              const patient = !warm || (parts.hands && !handsWarm);
              return new Promise<ViewerResults>((ok, fail) => {
                const ms = patient ? (opts.startMs ?? WORKER_START_MS) : (opts.frameMs ?? WORKER_FRAME_MS);
                const timer = setTimeout(() => die(new Error("the detection worker doesn't answer")), ms);
                waiting = { resolve: ok, reject: fail, timer };
                worker.postMessage({ type: "frame", image, stamp, parts }, [image]);
              });
            },
            close: () => die(new Error("closed")),
          });
          break;
        case "results":
          warm = true;
          if (m.results.hands) handsWarm = true;
          settle()?.resolve(m.results);
          break;
        case "error":
          settle()?.reject(new Error(m.message));
          break;
      }
    };
    worker.postMessage({ type: "start", setup, gpu: opts.gpu ?? true });
  });
}

/** The models on the page itself. */
export async function startPageDetector(loadLib: () => Promise<VisionLib>, setup: ModelSetup, gpu = true): Promise<Detector> {
  const lib = await loadLib();
  let models: Models;
  try {
    models = await createModels(lib, setup, gpu);
  } catch (err) {
    throw new PerceptionError("model-failed", `The detection models could not be created: ${String(err)}`, err);
  }
  return {
    delegates: models.delegates,
    where: "page",
    detect: async (picture, stamp, parts) => models.detect(picture, stamp, parts),
    close: () => models.close(),
  };
}

/** In a worker when the browser can, else on the page: slower for everything else there, but it works. */
export async function startDetector(loadLib: () => Promise<VisionLib>, setup: ModelSetup, gpu = true, worker = startWorkerDetector): Promise<Detector> {
  if (typeof Worker !== "undefined" && typeof createImageBitmap !== "undefined" && typeof OffscreenCanvas !== "undefined") {
    try {
      return await worker(setup, { gpu });
    } catch (err) {
      console.warn("[skilltree] detection can't run in a worker, so it runs on the page", err);
    }
  }
  return startPageDetector(loadLib, setup, gpu);
}
