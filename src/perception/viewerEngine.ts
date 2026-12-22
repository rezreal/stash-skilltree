// The webcam's MediaPipe models behind one small interface, run in a worker
// of their own or, where that can't start, on the page.
//
// The worker comes from a blob: URL made of these functions' own source
// (stash's CSP allows only blob: workers; vosk-browser does the same), so
// viewerModels and serveModels must not use anything from outside their own
// body: no imports, no module constants. test/perception/viewerEngine.test.ts
// runs their source on its own. Blob workers keep the page's origin and CSP:
// MediaPipe's script and wasm load with importScripts and fetch, same-origin.
//
// Each camera has its own worker, so two of them are analysed side by side.

import type * as MP from "@mediapipe/tasks-vision";
import { ASSETS, assetUrl } from "./assets.ts";
import { PerceptionError } from "./errors.ts";
import type { ViewerResults } from "./viewerFrame.ts";
import type { Delegate } from "./vision.ts";

type VisionLib = Pick<typeof MP, "FilesetResolver" | "FaceLandmarker" | "PoseLandmarker" | "HandLandmarker">;

export interface ModelUrls {
  bundle: string;
  wasm: string;
  face: string;
  pose: string;
  hands: string;
}

export interface ModelDelegates {
  face: Delegate;
  pose: Delegate;
}

/** What a picture is analysed from; VIDEO mode wants strictly increasing stamps. */
export interface ViewerModels {
  readonly delegates: ModelDelegates;
  /** hands: also run the hand model, which loads on the first such call (no hands in the results until then) */
  detect(image: TexImageSource, stamp: number, hands: boolean): ViewerResults;
  close(): void;
}

/** Self-contained (see the top): creates the models on the GPU, else on the CPU. */
export async function viewerModels(lib: VisionLib, urls: ModelUrls, gpu: boolean): Promise<ViewerModels> {
  const fileset = await lib.FilesetResolver.forVisionTasks(urls.wasm);
  let preferGpu = gpu;
  const create = async <T>(name: string, make: (delegate: "GPU" | "CPU") => Promise<T>): Promise<{ task: T; delegate: "GPU" | "CPU" }> => {
    if (preferGpu) {
      try {
        return { task: await make("GPU"), delegate: "GPU" };
      } catch (err) {
        console.warn(`[skilltree] ${name}: GPU delegate failed, using CPU`, err);
        preferGpu = false;
      }
    }
    return { task: await make("CPU"), delegate: "CPU" };
  };
  const face = await create("viewer face", (delegate) =>
    lib.FaceLandmarker.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: urls.face, delegate },
      runningMode: "VIDEO",
      numFaces: 1,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: true,
    }),
  );
  let pose: { task: MP.PoseLandmarker; delegate: "GPU" | "CPU" };
  try {
    pose = await create("viewer pose", (delegate) =>
      lib.PoseLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: urls.pose, delegate }, runningMode: "VIDEO", numPoses: 1 }),
    );
  } catch (err) {
    face.task.close();
    throw err;
  }
  let closed = false;
  let hands: { task: MP.HandLandmarker } | "loading" | "failed" | undefined;
  const loadHands = (): void => {
    hands = "loading";
    create("viewer hands", (delegate) =>
      lib.HandLandmarker.createFromOptions(fileset, { baseOptions: { modelAssetPath: urls.hands, delegate }, runningMode: "VIDEO", numHands: 2 }),
    ).then(
      (h) => {
        if (closed) h.task.close();
        else hands = h;
      },
      (err: unknown) => {
        console.warn("[skilltree] viewer hand model failed", err);
        hands = "failed";
      },
    );
  };
  return {
    delegates: { face: face.delegate, pose: pose.delegate },
    detect(image, stamp, wantHands) {
      if (wantHands && hands === undefined) loadHands();
      const f = face.task.detectForVideo(image, stamp);
      const p = pose.task.detectForVideo(image, stamp);
      const h = wantHands && typeof hands === "object" ? hands.task.detectForVideo(image, stamp).landmarks : undefined;
      // only what the mapper reads: the rest would be copied to the page for nothing
      return {
        faces: f.faceLandmarks,
        blendshapes: f.faceBlendshapes.map((b) => ({ categories: b.categories.map((c) => ({ categoryName: c.categoryName, score: c.score })) })),
        matrices: f.facialTransformationMatrixes.map((m) => ({ data: m.data })),
        poses: p.landmarks,
        worldPoses: p.worldLandmarks,
        ...(h ? { hands: h } : {}),
      };
    },
    close() {
      if (closed) return;
      closed = true;
      for (const t of [face.task, pose.task, typeof hands === "object" ? hands.task : undefined]) {
        try {
          t?.close();
        } catch {
          // already closed
        }
      }
    },
  };
}

export type ToWorker = { type: "start"; urls: ModelUrls; gpu: boolean } | { type: "frame"; image: ImageBitmap; stamp: number; hands: boolean };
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
export function serveModels(scope: WorkerScope, make: typeof viewerModels): void {
  let models: ViewerModels | undefined;
  scope.onmessage = ({ data: m }) => {
    if (m.type === "start") {
      const start = async (): Promise<void> => {
        scope.importScripts(m.urls.bundle);
        models = await make(scope.Vision!, m.urls, m.gpu);
        scope.postMessage({ type: "ready", delegates: models.delegates });
      };
      start().catch((err: unknown) => scope.postMessage({ type: "failed", message: String(err) }));
      return;
    }
    try {
      scope.postMessage({ type: "results", results: models!.detect(m.image, m.stamp, m.hands) });
    } catch (err) {
      scope.postMessage({ type: "error", message: String(err) });
    } finally {
      m.image.close();
    }
  };
}

export const workerSource = (): string => `"use strict";(${serveModels.toString()})(self, ${viewerModels.toString()});`;

export function modelUrls(baseUrl?: string): ModelUrls {
  return {
    bundle: assetUrl(ASSETS.visionBundle, baseUrl),
    // no trailing slash: MediaPipe appends "/vision_wasm_internal.js"
    wasm: assetUrl(ASSETS.visionWasm, baseUrl),
    face: assetUrl(ASSETS.faceModel, baseUrl),
    pose: assetUrl(ASSETS.poseLiteModel, baseUrl),
    hands: assetUrl(ASSETS.handModel, baseUrl),
  };
}

/** Runs the models somewhere; one picture at a time. */
export interface ViewerDetector {
  readonly delegates: ModelDelegates;
  readonly where: "worker" | "page";
  detect(video: HTMLVideoElement, stamp: number, hands: boolean): Promise<ViewerResults>;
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
    return new Worker(url, { name: "skilltree-webcam" }) as unknown as WorkerLike;
  } finally {
    // the worker has its source by reference already; give slow starters time
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/** The models in a worker of their own. Rejects when it can't start. */
export function startWorkerDetector(
  urls: ModelUrls,
  opts: { open?: () => WorkerLike; grab?: (video: HTMLVideoElement) => Promise<ImageBitmap>; startMs?: number; frameMs?: number; gpu?: boolean } = {},
): Promise<ViewerDetector> {
  const grab = opts.grab ?? ((v: HTMLVideoElement) => createImageBitmap(v));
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
            async detect(video, stamp, hands) {
              if (dead) throw dead;
              const image = await grab(video);
              if (dead) {
                image.close();
                throw dead;
              }
              const patient = !warm || (hands && !handsWarm);
              return new Promise<ViewerResults>((ok, fail) => {
                const ms = patient ? (opts.startMs ?? WORKER_START_MS) : (opts.frameMs ?? WORKER_FRAME_MS);
                const timer = setTimeout(() => die(new Error("the detection worker doesn't answer")), ms);
                waiting = { resolve: ok, reject: fail, timer };
                worker.postMessage({ type: "frame", image, stamp, hands }, [image]);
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
    worker.postMessage({ type: "start", urls, gpu: opts.gpu ?? true });
  });
}

/** The models on the page itself. */
export async function startPageDetector(loadLib: () => Promise<VisionLib>, urls: ModelUrls, gpu = true): Promise<ViewerDetector> {
  const lib = await loadLib();
  let models: ViewerModels;
  try {
    models = await viewerModels(lib, urls, gpu);
  } catch (err) {
    throw new PerceptionError("model-failed", `The webcam models could not be created: ${String(err)}`, err);
  }
  return {
    delegates: models.delegates,
    where: "page",
    detect: async (video, stamp, hands) => models.detect(video, stamp, hands),
    close: () => models.close(),
  };
}

/** In a worker when the browser can, else on the page: slower for everything else there, but it works. */
export async function startDetector(loadLib: () => Promise<VisionLib>, urls: ModelUrls, gpu = true, worker = startWorkerDetector): Promise<ViewerDetector> {
  if (typeof Worker !== "undefined" && typeof createImageBitmap !== "undefined" && typeof OffscreenCanvas !== "undefined") {
    try {
      return await worker(urls, { gpu });
    } catch (err) {
      console.warn("[skilltree] webcam detection can't run in a worker, so it runs on the page", err);
    }
  }
  return startPageDetector(loadLib, urls, gpu);
}
