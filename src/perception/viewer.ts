// The viewer's webcam for a viewing session: presence all the time, body /
// head actions during prompts. startViewer() opens the camera and runs the
// analysis loop at a configurable rate; stopViewer() stops the tracks so the
// camera light goes off.
//
// Rates: VIEWER_RATE.idle (1 Hz) while no action prompt is active, .action
// (15 Hz) during one - the caller switches with setRate(). Idle only looks for
// a face, and for a body when there is none; during a prompt setNeeds() says
// which of the two has to run at that rate. The loop uses
// setTimeout, which browsers throttle to ~1 Hz in hidden tabs.

import type { ViewerFrame } from "../prompts/types.ts";
import { PerceptionError } from "./errors.ts";
import { clampRate, nextDelay } from "./time.ts";
import { createViewerAnalyzer } from "./vision.ts";
import type { Delegate, ViewerAnalyzer, ViewerNeeds } from "./vision.ts";
import { createDarkMonitor, meanBrightness } from "./light.ts";
import { allowLongExposure, openWebcam, stopStream } from "./webcam.ts";
import type { WebcamOptions } from "./webcam.ts";

// idle only serves presence (DEFAULT_PRESENCE_STALE_MS 3 s, grace 1.5 s) and
// the choice between two cameras (CAMERA_PICK.staleMs)
export const VIEWER_RATE = { idle: 1, action: 15 } as const;

export interface ViewerSessionOptions {
  /** analysis rate in Hz (default VIEWER_RATE.idle) */
  rateHz?: number;
  /** preferred delegate for the models (default GPU) */
  delegate?: Delegate;
  webcam?: WebcamOptions;
  /** a <video> to show the webcam in (preview); default a detached one */
  video?: HTMLVideoElement;
  /** clock, default performance.now */
  now?: () => number;
}

export interface ViewerSession {
  readonly stream: MediaStream;
  readonly video: HTMLVideoElement;
  readonly rate: number;
  readonly running: boolean;
  /** the most recent frame (null before the first) */
  latest(): ViewerFrame | null;
  onFrame(cb: (f: ViewerFrame) => void): () => void;
  /** camera lost (unplugged, revoked) or repeated analysis failures */
  onError(cb: (e: PerceptionError) => void): () => void;
  setRate(hz: number): void;
  /** also track the viewer's hands (ViewerFrame.hands; the hand model loads on first use) */
  setHands(on: boolean): void;
  /** what the frames are for; undefined: presence at the idle rate, face and body above it */
  setNeeds(needs: ViewerNeeds | undefined): void;
  /** same as stopViewer(session) */
  stop(): void;
}

/** Consecutive failed analyses before onError fires (once). */
const MAX_FAILURES = 20;

/** The brightness is measured this often, ms. */
const LIGHT_EVERY_MS = 1000;

/** Mean brightness of the current picture on a tiny canvas; undefined when it can't be read. */
function createBrightnessReader(video: HTMLVideoElement): () => number | undefined {
  let ctx: CanvasRenderingContext2D | null | undefined;
  return () => {
    try {
      if (ctx === undefined) {
        const c = document.createElement("canvas");
        c.width = 32;
        c.height = 24;
        ctx = c.getContext("2d", { willReadFrequently: true });
      }
      if (!ctx) return undefined;
      ctx.drawImage(video, 0, 0, 32, 24);
      return meanBrightness(ctx.getImageData(0, 0, 32, 24).data);
    } catch {
      return undefined;
    }
  };
}

/** Opens the webcam and starts analysing it. Rejects with PerceptionError. */
export async function startViewer(opts: ViewerSessionOptions = {}): Promise<ViewerSession> {
  const now = opts.now ?? (() => performance.now());
  const stream = await openWebcam(opts.webcam);
  let analyzer: ViewerAnalyzer;
  try {
    analyzer = await createViewerAnalyzer(stream, { video: opts.video, delegate: opts.delegate });
  } catch (err) {
    stopStream(stream);
    throw err instanceof PerceptionError ? err : new PerceptionError("model-failed", String(err), err);
  }

  let rate = clampRate(opts.rateHz ?? VIEWER_RATE.idle, VIEWER_RATE.idle);
  let running = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let latest: ViewerFrame | null = null;
  let failures = 0;
  let failureReported = false;
  let hands = false;
  let needs: ViewerNeeds | undefined;
  const brightness = createBrightnessReader(analyzer.video);
  const isDark = createDarkMonitor();
  let dark = false;
  let lightAt = -Infinity;
  let lowLight = false;
  const frameCbs = new Set<(f: ViewerFrame) => void>();
  const errorCbs = new Set<(e: PerceptionError) => void>();

  const emitError = (e: PerceptionError): void => {
    for (const cb of errorCbs) cb(e);
  };

  // the next picture is taken only after this one is done, so a slow computer drops pictures instead of queueing them
  const tick = async (): Promise<void> => {
    timer = undefined;
    if (!running) return;
    const started = now();
    const frame = await analyzer.analyze(started, { hands, needs: needs ?? { face: true, pose: rate > VIEWER_RATE.idle } });
    if (!running) return;
    if (frame) {
      failures = 0;
      failureReported = false;
      if (started - lightAt >= LIGHT_EVERY_MS) {
        lightAt = started;
        const b = brightness();
        const next = b === undefined ? dark : isDark(started, b);
        // longer exposure from the first dark spell on; going back would only darken it again
        if (next && !lowLight) {
          lowLight = true;
          void allowLongExposure(stream, opts.webcam);
        }
        dark = next;
      }
      if (dark) frame.dark = true;
      latest = frame;
      for (const cb of frameCbs) cb(frame);
    } else if (analyzer.lastError !== undefined && ++failures >= MAX_FAILURES && !failureReported) {
      failureReported = true;
      emitError(new PerceptionError("model-failed", `Webcam analysis keeps failing: ${String(analyzer.lastError)}`, analyzer.lastError));
    }
    if (running) timer = setTimeout(run, nextDelay(rate, started, now()));
  };

  const run = (): void => void tick();

  const onEnded = (): void => {
    if (running) emitError(new PerceptionError("device-busy", "The webcam stopped (unplugged or access revoked)."));
  };
  for (const t of stream.getVideoTracks()) t.addEventListener("ended", onEnded);

  const session: ViewerSession = {
    stream,
    video: analyzer.video,
    get rate() {
      return rate;
    },
    get running() {
      return running;
    },
    latest: () => latest,
    onFrame(cb) {
      frameCbs.add(cb);
      return () => frameCbs.delete(cb);
    },
    onError(cb) {
      errorCbs.add(cb);
      return () => errorCbs.delete(cb);
    },
    setRate(hz) {
      const next = clampRate(hz, rate);
      if (next === rate) return;
      rate = next;
      // apply right away instead of after a long idle delay
      if (running && timer !== undefined) {
        clearTimeout(timer);
        timer = setTimeout(run, 0);
      }
    },
    setHands(on) {
      hands = on;
    },
    setNeeds(next) {
      needs = next;
    },
    stop() {
      if (!running) return;
      running = false;
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
      for (const t of stream.getVideoTracks()) t.removeEventListener("ended", onEnded);
      analyzer.dispose();
      stopStream(stream);
      frameCbs.clear();
      errorCbs.clear();
    },
  };
  timer = setTimeout(run, 0);
  return session;
}

/** Ends a viewer session: stops the loop, closes the models, stops the camera. */
export function stopViewer(session: ViewerSession | null | undefined): void {
  session?.stop();
}
