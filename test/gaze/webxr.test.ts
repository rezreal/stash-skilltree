import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createWebXRSource, screenToPageVideo } from "../../src/gaze/webxr.ts";
import type { PageVideoBox, StashXRHost, StashXRScreen, XRFrameLike, XRPoseLike, XRSessionLike } from "../../src/gaze/webxr.ts";
import { mapGazeSample } from "../../src/player/gazeGeometry.ts";
import { IDENTITY_CALIBRATION } from "../../src/gaze/types.ts";
import type { GazeSample, GazeStatus, WindowGeometry } from "../../src/gaze/types.ts";
import type { Quat } from "../../src/gaze/xrMath.ts";
import { FakeClock, FakeTarget } from "./fakes.ts";

const close = (a: number, b: number, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

function yawQuat(deg: number): Quat {
  const h = (deg * Math.PI) / 360;
  return { x: 0, y: Math.sin(h), z: 0, w: Math.cos(h) };
}
const pose = (orientation: Quat, position = { x: 0, y: 1.6, z: 0 }): XRPoseLike => ({ transform: { position, orientation } });

const SCREEN: StashXRScreen = {
  origin: { x: 0, y: 1.6, z: -2 },
  right: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  widthM: 1.6,
  heightM: 0.9,
};

class FakeHost implements StashXRHost {
  session: XRSessionLike | null = null;
  refSpace: unknown = { ref: true };
  screenValue: StashXRScreen | null = SCREEN;
  eyePose: XRPoseLike | null = null;
  sessionCbs = new Set<(s: XRSessionLike | null) => void>();
  frameCbs = new Set<(f: XRFrameLike, r: unknown) => void>();
  onSession(cb: (s: XRSessionLike | null) => void) {
    this.sessionCbs.add(cb);
    return () => void this.sessionCbs.delete(cb);
  }
  onFrame(cb: (f: XRFrameLike, r: unknown) => void) {
    this.frameCbs.add(cb);
    return () => void this.frameCbs.delete(cb);
  }
  screen() {
    return this.screenValue;
  }
  eyeGaze?: (f: XRFrameLike, r: unknown) => XRPoseLike | null;
  start(session: XRSessionLike = {}) {
    this.session = session;
    for (const cb of this.sessionCbs) cb(session);
  }
  end() {
    this.session = null;
    for (const cb of this.sessionCbs) cb(null);
  }
  frame(viewer: XRPoseLike | null, extra: Partial<XRFrameLike> = {}) {
    const refSpace = this.refSpace;
    const f: XRFrameLike = {
      session: this.session ?? undefined,
      getViewerPose: (r) => {
        assert.equal(r, refSpace);
        return viewer;
      },
      ...extra,
    };
    for (const cb of this.frameCbs) cb(f, refSpace);
  }
}

function setup(opts: { host?: FakeHost | undefined; rayMode?: "head" | "controller"; pageVideo?: () => PageVideoBox | undefined } = {}) {
  const clock = new FakeClock();
  const win = new FakeTarget();
  let host = "host" in opts ? opts.host : new FakeHost();
  const src = createWebXRSource({
    host: () => host,
    window: win,
    viewport: () => ({ width: 1280, height: 720 }),
    now: clock.now,
    timers: clock,
    rayMode: opts.rayMode,
    ...(opts.pageVideo ? { pageVideo: opts.pageVideo } : {}),
  });
  const samples: GazeSample[] = [];
  const statuses: GazeStatus[] = [];
  src.onSample((s) => samples.push(s));
  src.onStatus((s) => statuses.push(s));
  return {
    clock,
    win,
    src,
    samples,
    statuses,
    get host() {
      return host;
    },
    setHost(h: FakeHost | undefined) {
      host = h;
    },
  };
}

describe("createWebXRSource: WebXR head gaze", () => {
  it("is disconnected (fallback attention) until a VR session runs", async () => {
    const t = setup();
    await t.src.connect();
    assert.equal(t.src.status().connection, "disconnected");
    assert.match(t.src.status().message!, /No VR session/);
    t.host!.start();
    assert.equal(t.src.status().connection, "connected");
    assert.equal(t.statuses.at(-1)!.connection, "connected");
  });

  it("maps the viewer's forward ray to viewport px, marked as head gaze", async () => {
    const t = setup();
    await t.src.connect();
    t.host!.start();
    t.host!.frame(pose(yawQuat(0)));
    const s = t.samples.at(-1)!;
    assert.equal(s.valid, true);
    close(s.x, 640);
    close(s.y, 360);
    const st = t.src.status();
    assert.equal(st.signal, "head");
    assert.equal(st.space, "viewport");
    assert.deepEqual(st.screen, { x: 0, y: 0, width: 1280, height: 720 });
    assert.equal(st.tracking, true);
    assert.match(st.message!, /Head gaze/);
    // turn right so the ray hits x = +0.4 m: u = 0.75
    t.host!.frame(pose(yawQuat((-Math.atan(0.4 / 2) * 180) / Math.PI)));
    close(t.samples.at(-1)!.x, 960);
  });

  it("samples pass the player's mapping unchanged (no window geometry)", async () => {
    const t = setup();
    await t.src.connect();
    t.host!.start();
    t.host!.frame(pose(yawQuat(0)));
    const geo: WindowGeometry = {
      screenX: 500, screenY: 300, outerWidth: 1300, outerHeight: 800, innerWidth: 1280, innerHeight: 720,
      devicePixelRatio: 2, fullscreen: false,
    };
    const st = t.src.status();
    const m = mapGazeSample(t.samples.at(-1)!, geo, IDENTITY_CALIBRATION, st.screen, st.space);
    assert.deepEqual(m.raw, { x: 640, y: 360 });
    assert.deepEqual(m.point, { x: 640, y: 360 });
  });

  it("uses the viewport the host's screen shows when given", async () => {
    const t = setup();
    t.host!.screenValue = { ...SCREEN, viewport: { width: 1920, height: 1080 } };
    await t.src.connect();
    t.host!.start();
    t.host!.frame(pose(yawQuat(0)));
    close(t.samples.at(-1)!.x, 960);
    assert.deepEqual(t.src.status().screen, { x: 0, y: 0, width: 1920, height: 1080 });
  });

  it("looking a little past the edge is a valid outside point; far off or behind is invalid", async () => {
    const t = setup();
    await t.src.connect();
    t.host!.start();
    t.host!.frame(pose(yawQuat(-30))); // x = 2 tan30 = 1.155 m -> u ≈ 1.22
    const near = t.samples.at(-1)!;
    assert.equal(near.valid, true);
    assert.ok(near.x > 1280);
    t.host!.frame(pose(yawQuat(-60))); // u ≈ 2.67 > 1 + maxOffscreen
    assert.equal(t.samples.at(-1)!.valid, false);
    assert.equal(t.src.status().tracking, false);
    t.host!.frame(pose(yawQuat(180))); // behind the viewer
    assert.equal(t.samples.at(-1)!.valid, false);
    t.host!.frame(pose(yawQuat(90))); // parallel to the screen
    assert.equal(t.samples.at(-1)!.valid, false);
  });

  it("no viewer pose or no screen placed -> invalid samples", async () => {
    const t = setup();
    await t.src.connect();
    t.host!.start();
    t.host!.frame(null);
    assert.equal(t.samples.at(-1)!.valid, false);
    assert.ok(Number.isNaN(t.samples.at(-1)!.x));
    t.host!.screenValue = null;
    t.host!.frame(pose(yawQuat(0)));
    assert.equal(t.samples.at(-1)!.valid, false);
    t.host!.frame({ transform: { position: { x: Number.NaN, y: 0, z: 0 }, orientation: yawQuat(0) } });
    assert.equal(t.samples.at(-1)!.valid, false);
  });

  it("a throwing getViewerPose is an invalid sample, not a crash", async () => {
    const t = setup();
    await t.src.connect();
    t.host!.start();
    for (const cb of t.host!.frameCbs) {
      cb({ getViewerPose: () => { throw new Error("session ended"); } }, t.host!.refSpace);
    }
    assert.equal(t.samples.at(-1)!.valid, false);
  });

  it("controller mode follows the right controller's target ray, else the head", async () => {
    const t = setup({ rayMode: "controller" });
    await t.src.connect();
    const left = { handedness: "left", targetRayMode: "tracked-pointer", targetRaySpace: "L" };
    const right = { handedness: "right", targetRayMode: "tracked-pointer", targetRaySpace: "R" };
    const gazeInput = { handedness: "none", targetRayMode: "gaze", targetRaySpace: "G" };
    t.host!.start({ inputSources: [gazeInput, left, right] });
    const spaces: unknown[] = [];
    t.host!.frame(pose(yawQuat(0)), {
      getPose: (space) => {
        spaces.push(space);
        return pose(yawQuat((-Math.atan(0.4 / 2) * 180) / Math.PI));
      },
    });
    assert.deepEqual(spaces, ["R"]);
    close(t.samples.at(-1)!.x, 960);
    // no controller pose -> head
    t.host!.frame(pose(yawQuat(0)), { getPose: () => null });
    close(t.samples.at(-1)!.x, 640);
  });

  it("an eye-gaze pose from the host (future eye tracking) wins and is marked as eyes", async () => {
    const t = setup();
    await t.src.connect();
    t.host!.eyeGaze = () => pose(yawQuat((-Math.atan(0.4 / 2) * 180) / Math.PI));
    t.host!.start();
    t.host!.frame(pose(yawQuat(0)));
    close(t.samples.at(-1)!.x, 960);
    assert.equal(t.src.status().signal, "eyes");
    t.host!.eyeGaze = () => null;
    t.host!.frame(pose(yawQuat(0)));
    assert.equal(t.src.status().signal, "head");
  });

  it("picks up a host that appears later (stashxr:ready) and stops on session end", async () => {
    const t = setup({ host: undefined });
    await t.src.connect();
    assert.match(t.src.status().message!, /isn't loaded/);
    const host = new FakeHost();
    t.setHost(host);
    t.win.dispatch("stashxr:ready");
    assert.equal(host.frameCbs.size, 1);
    host.start();
    assert.equal(t.src.status().connection, "connected");
    host.end();
    assert.equal(t.src.status().connection, "disconnected");
    assert.equal(t.statuses.at(-1)!.connection, "disconnected");
  });

  it("polls for a host published without the ready event", async () => {
    const t = setup({ host: undefined });
    await t.src.connect();
    const host = new FakeHost();
    t.setHost(host);
    t.clock.advance(600);
    assert.equal(host.frameCbs.size, 1);
  });

  it("disconnect unsubscribes everything", async () => {
    const t = setup();
    await t.src.connect();
    t.host!.start();
    assert.ok(t.win.count() > 0);
    t.src.disconnect();
    assert.equal(t.host!.frameCbs.size, 0);
    assert.equal(t.host!.sessionCbs.size, 0);
    assert.equal(t.win.count(), 0);
    assert.equal(t.clock.pending, 0);
    const n = t.samples.length;
    t.host!.frame(pose(yawQuat(0)));
    assert.equal(t.samples.length, n);
    assert.equal(t.src.status().connection, "disconnected");
  });
});

describe("focus mode: gaze on the XR video mapped onto the page video", () => {
  // the page video: 1280 x 540 box showing a 3840 x 1080 SBS frame (contain: 1280 x 360, 90 px bars)
  const BOX: PageVideoBox = { rect: { left: 100, top: 50, width: 1280, height: 540 }, videoWidth: 3840, videoHeight: 1080 };
  const LEFT_EYE = { x: 0, y: 0, width: 1920, height: 1080 };

  it("screenToPageVideo: contain fit and the frame rect", () => {
    const vp = { width: 1920, height: 1080 };
    const centre = screenToPageVideo({ x: 960, y: 540 }, vp, LEFT_EYE, BOX)!;
    // left-eye centre = frame (960, 540) -> scale 1/3 -> (320, 180) + box offset (100, 50 + 90)
    close(centre.x, 420);
    close(centre.y, 320);
    const corner = screenToPageVideo({ x: 0, y: 0 }, vp, LEFT_EYE, BOX)!;
    close(corner.x, 100);
    close(corner.y, 140);
    // a 180 crop: a half-size viewport of a frame region
    const crop = screenToPageVideo({ x: 720, y: 720 }, { width: 1440, height: 1440 }, { x: 2160, y: 720, width: 1440, height: 1440 }, {
      rect: { left: 0, top: 0, width: 5760, height: 2880 }, videoWidth: 5760, videoHeight: 2880,
    })!;
    close(crop.x, 2880);
    close(crop.y, 1440);
    assert.equal(screenToPageVideo({ x: 1, y: 1 }, vp, LEFT_EYE, { ...BOX, videoWidth: 0 }), undefined);
    assert.equal(screenToPageVideo({ x: 1, y: 1 }, vp, LEFT_EYE, { ...BOX, rect: { ...BOX.rect, width: 0 } }), undefined);
  });

  it("samples land on the page video's box, in the page's viewport space", async () => {
    let box: PageVideoBox | undefined = BOX;
    const t = setup({ pageVideo: () => box });
    t.host!.screenValue = { ...SCREEN, content: "video", viewport: { width: 1920, height: 1080 }, frameRect: LEFT_EYE };
    await t.src.connect();
    t.host!.start();
    t.host!.frame(pose(yawQuat(0)));
    const s = t.samples.at(-1)!;
    assert.equal(s.valid, true);
    close(s.x, 420);
    close(s.y, 320);
    assert.deepEqual(t.src.status().screen, { x: 0, y: 0, width: 1280, height: 720 });
    // no page video (stash-webxr's own library playback): screen px as before
    box = undefined;
    t.host!.frame(pose(yawQuat(0)));
    close(t.samples.at(-1)!.x, 960);
  });

  it("without frameRect the whole frame is assumed; the console is never mapped", async () => {
    const t = setup({ pageVideo: () => BOX });
    t.host!.screenValue = { ...SCREEN, content: "video", viewport: { width: 3840, height: 1080 } };
    await t.src.connect();
    t.host!.start();
    t.host!.frame(pose(yawQuat(0)));
    close(t.samples.at(-1)!.x, 740); // frame centre 1920 / 3 + 100
    t.host!.screenValue = { ...SCREEN, viewport: { width: 2048, height: 1152 } };
    t.host!.frame(pose(yawQuat(0)));
    close(t.samples.at(-1)!.x, 1024);
  });
});
