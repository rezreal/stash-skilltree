// MediaPipe adapters: landmarks of the person in the video (pose, face,
// hands) and of the viewer on the webcam (face with blendshapes + head pose,
// body pose). Browser-only; the mapping to PersonFrame / ViewerFrame is pure
// (personFrame.ts, viewerFrame.ts).
//
// The models run in workers (engine.ts), or on the page where those can't
// start. The library, its wasm and the .task models load lazily and same-origin
// from the plugin assets (script-src and connect-src 'self'; WebAssembly
// compiles under stash's 'unsafe-eval'). stash streams are same-origin too, so
// their pictures aren't tainted.

import type * as MP from "@mediapipe/tasks-vision";
import type { PersonFrame, ViewerFrame } from "../prompts/types.ts";
import { ASSETS, assetUrl } from "./assets.ts";
import { startDetector, videoSetup, webcamSetup, type Detector, type ModelDelegates } from "./engine.ts";
import { PerceptionError } from "./errors.ts";
import { loadScriptGlobal } from "./loader.ts";
import { mapPersonFrame } from "./personFrame.ts";
import { createMonotonic } from "./time.ts";
import { createViewerFrameMapper } from "./viewerFrame.ts";

export type Delegate = "GPU" | "CPU";
type VisionLib = typeof MP;

/** Which models to run for one analyze() call (default all that were created). */
export interface PersonParts {
  pose?: boolean;
  face?: boolean;
  hands?: boolean;
}

export interface PersonAnalyzer {
  /**
   * Analyses the current video frame, which videoTime belongs to. Throttle in
   * the caller (~10 Hz), one call at a time. Null when the video has no frame
   * yet or detection failed (see lastError). Parts switched off in `only`
   * come back as empty lists.
   */
  analyze(videoTime: number, nowMs: number, only?: PersonParts): Promise<PersonFrame | null>;
  readonly delegates: ModelDelegates;
  /** the models run in a worker, or on the page where that can't start */
  readonly where: "worker" | "page";
  readonly lastError: unknown;
  dispose(): void;
}

export interface ViewerAnalyzerOptions {
  /** a <video> to play the stream in (e.g. a visible preview); default a detached one */
  video?: HTMLVideoElement;
  delegate?: Delegate;
  baseUrl?: string;
}

/** What the webcam's frames are for: the face, the body or both. */
export interface ViewerNeeds {
  face: boolean;
  pose: boolean;
}

/** ms between looks of the model that isn't needed, a bit under the idle rate's second */
const SPARE_MS = 900;

export interface ViewerAnalyzer {
  /** the element the webcam stream plays in */
  readonly video: HTMLVideoElement;
  /**
   * Analyses the current webcam frame; null before the first frame or on
   * failure. hands: also run the hand model (created on the first such call,
   * so frames carry hands only once it has loaded). needs: the models to run
   * every time (default both); the other one then looks at most once per
   * SPARE_MS, when the needed one finds nobody. One call at a time.
   */
  analyze(nowMs: number, opts?: { hands?: boolean; needs?: ViewerNeeds }): Promise<ViewerFrame | null>;
  readonly delegates: ModelDelegates;
  /** the models run in a worker, or on the page where that can't start */
  readonly where: "worker" | "page";
  readonly lastError: unknown;
  /** Closes the models and detaches the stream. Does NOT stop the stream's tracks. */
  dispose(): void;
}

/** Loads the MediaPipe bundle from the plugin assets (once). */
export function loadVisionLib(baseUrl?: string): Promise<VisionLib> {
  return loadScriptGlobal<VisionLib>(assetUrl(ASSETS.visionBundle, baseUrl), "Vision");
}

function hasFrame(video: HTMLVideoElement): boolean {
  return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0;
}

/** Analyses the person in a video, in a worker of its own where possible. */
export async function createPersonAnalyzer(video: HTMLVideoElement, parts: PersonParts = {}, opts: { delegate?: Delegate; baseUrl?: string } = {}): Promise<PersonAnalyzer> {
  const want = { pose: parts.pose !== false, face: parts.face !== false, hands: parts.hands !== false };
  const detector: Detector = await startDetector(() => loadVisionLib(opts.baseUrl), videoSetup(want, opts.baseUrl), (opts.delegate ?? "GPU") === "GPU");
  const ts = createMonotonic();
  try {
    // The graphics card prepares the models on the first picture, which can take
    // many seconds: do it now, so a prompt isn't already waiting for it.
    const blank = document.createElement("canvas");
    blank.width = blank.height = 64;
    blank.getContext("2d")?.fillRect(0, 0, 64, 64);
    await detector.detect(blank, ts(performance.now()), want);
  } catch (err) {
    detector.close();
    throw new PerceptionError("model-failed", `The detection models don't run: ${String(err)}`, err);
  }
  let lastError: unknown;
  let disposed = false;
  return {
    delegates: detector.delegates,
    where: detector.where,
    get lastError() {
      return lastError;
    },
    async analyze(videoTime, nowMs, only = {}) {
      if (disposed || !hasFrame(video)) return null;
      try {
        const results = await detector.detect(video, ts(nowMs), {
          pose: want.pose && only.pose !== false,
          face: want.face && only.face !== false,
          hands: want.hands && only.hands !== false,
        });
        if (disposed) return null;
        lastError = undefined;
        return mapPersonFrame(videoTime, results);
      } catch (err) {
        if (!disposed) lastError = err;
        return null;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      detector.close();
    },
  };
}

/** Plays the stream and analyses it with the webcam's models, in a worker of its own where possible. */
export async function createViewerAnalyzer(stream: MediaStream, opts: ViewerAnalyzerOptions = {}): Promise<ViewerAnalyzer> {
  const detector: Detector = await startDetector(() => loadVisionLib(opts.baseUrl), webcamSetup(opts.baseUrl), (opts.delegate ?? "GPU") === "GPU");
  const video = opts.video ?? document.createElement("video");
  try {
    video.muted = true;
    video.playsInline = true;
    video.autoplay = true;
    video.srcObject = stream;
    await video.play();
  } catch (err) {
    detector.close();
    video.srcObject = null;
    throw new PerceptionError("device-busy", `The webcam stream could not be played: ${String(err)}`, err);
  }
  const ts = createMonotonic();
  const mapper = createViewerFrameMapper();
  let spareAt = -Infinity;
  let lastError: unknown;
  let disposed = false;
  return {
    video,
    delegates: detector.delegates,
    where: detector.where,
    get lastError() {
      return lastError;
    },
    async analyze(nowMs, aopts) {
      if (disposed || !hasFrame(video)) return null;
      const aspect = video.videoWidth / video.videoHeight;
      try {
        const needs = aopts?.needs ?? { face: true, pose: true };
        const spare = nowMs - spareAt >= SPARE_MS && "spare";
        const results = await detector.detect(video, ts(nowMs), { face: needs.face || spare, pose: needs.pose || spare, hands: !!aopts?.hands });
        if (disposed) return null;
        if ((!needs.face && results.faces) || (!needs.pose && results.poses)) spareAt = nowMs;
        lastError = undefined;
        return mapper.map(nowMs, { ...results, aspect });
      } catch (err) {
        if (!disposed) lastError = err;
        return null;
      }
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      detector.close();
      try {
        video.pause();
      } catch {
        // ignore
      }
      video.srcObject = null;
    },
  };
}
