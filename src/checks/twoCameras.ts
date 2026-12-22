// One or two webcams behind one camera session (camera.ts). Each keeps its
// own analysis; the second one's frames are marked `camera: 1` and arrive
// between the first one's, all on the same clock. If one camera fails, the
// other goes on and the reason is kept in `cameras()`. With `combine`, frames
// also carry the 3D body put together from both (perception/combine.ts).

import { createBodyCombiner } from "../perception/combine.ts";
import { PerceptionError } from "../perception/errors.ts";
import type { ViewerFrame } from "../prompts/types.ts";
import { toPerceptionError, type CameraSessionLike, type CameraView } from "./camera.ts";

export type StartCamera = () => Promise<CameraSessionLike>;

const deviceOf = (s: CameraSessionLike): string | undefined => s.stream.getVideoTracks?.()[0]?.getSettings?.().deviceId;

/** Starts the given cameras, one after the other (one permission question at a time). */
export async function startCameras(first: StartCamera | undefined, second: StartCamera | undefined, opts: { combine?: boolean } = {}): Promise<CameraSessionLike> {
  const slots: { session?: CameraSessionLike; problem?: PerceptionError }[] = [{}, {}];
  for (const [i, start] of [first, second].entries()) {
    if (!start) continue;
    try {
      slots[i]!.session = await start();
    } catch (err) {
      slots[i]!.problem = toPerceptionError(err);
    }
  }
  const [a, b] = [slots[0]!, slots[1]!];
  if (a.session && b.session) {
    const id = deviceOf(a.session);
    if (id !== undefined && id === deviceOf(b.session)) {
      b.session.stop();
      delete b.session;
      b.problem = new PerceptionError("no-device", "This is the same camera as the first one. Pick another.");
    }
  }
  if (!a.session && !b.session) throw a.problem ?? b.problem ?? new PerceptionError("no-device", "No camera is switched on.");

  const alone = !(a.session && b.session);
  const combiner = opts.combine && !alone ? createBodyCombiner() : undefined;
  const frameCbs = new Set<(f: ViewerFrame) => void>();
  const errorCbs = new Set<(e: PerceptionError) => void>();
  slots.forEach((slot, i) => {
    slot.session?.onFrame((f) => {
      if (i === 1 && !alone) f.camera = 1;
      if (combiner && a.session && b.session) {
        combiner.push(i === 1 ? 1 : 0, f.t, f.world);
        f.combine = combiner.state;
        const body = combiner.body(f.t);
        if (body) f.body = body;
      }
      for (const cb of frameCbs) cb(f);
    });
    slot.session?.onError((e) => {
      const s = slot.session;
      if (!s) return;
      delete slot.session;
      slot.problem = e;
      s.stop();
      if (!a.session && !b.session) for (const cb of errorCbs) cb(e);
    });
  });
  const main = (a.session ?? b.session)!;
  const running = () => slots.flatMap((s) => (s.session ? [s.session] : []));
  return {
    get stream() {
      return (running()[0] ?? main).stream;
    },
    latest: () => running()[0]?.latest() ?? null,
    onFrame(cb) {
      frameCbs.add(cb);
      return () => frameCbs.delete(cb);
    },
    onError(cb) {
      errorCbs.add(cb);
      return () => errorCbs.delete(cb);
    },
    setRate(hz) {
      for (const s of running()) s.setRate(hz);
    },
    setHands(on) {
      for (const s of running()) s.setHands?.(on);
    },
    setNeeds(needs) {
      for (const s of running()) s.setNeeds?.(needs);
    },
    cameras: () =>
      slots.map((s): CameraView => ({ ...(s.session ? { stream: s.session.stream } : {}), ...(s.problem ? { problem: s.problem } : {}) })),
    stop() {
      for (const s of running()) s.stop();
      frameCbs.clear();
      errorCbs.clear();
    },
  };
}
