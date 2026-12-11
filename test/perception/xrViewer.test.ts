import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createXRViewer, readXRSnapshot, xrHandsState, XR_JOINTS, type XRHandsFrame } from "../../src/perception/xrViewer.ts";
import type { StashXRHost, XRFrameLike, XRSessionLike } from "../../src/gaze/webxr.ts";
import type { ViewerFrame } from "../../src/prompts/types.ts";

const REF = { ref: true };

/** an XRHand: joint name -> a fake joint space */
const fakeHand = (side: string) => ({ get: (name: string) => ({ side, name }) });

/** joint poses: the wrist at `wrist`, other joints 5 cm in front */
function fakeFrame(session: XRSessionLike & Record<string, unknown>, opts: { head?: boolean; wrist?: Record<string, { x: number; y: number; z: number }> } = {}): XRHandsFrame {
  return {
    session: session as XRHandsFrame["session"],
    getViewerPose: (ref) => {
      assert.equal(ref, REF);
      return opts.head === false ? null : { transform: { position: { x: 0, y: 1.2, z: 0, w: 1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } };
    },
    getJointPose: (space, ref) => {
      assert.equal(ref, REF);
      const { side, name } = space as { side: string; name: string };
      const w = opts.wrist?.[side];
      if (!w) return null;
      const dz = name === "wrist" ? 0 : -0.05;
      return { transform: { position: { x: w.x, y: w.y, z: w.z + dz, w: 1 }, orientation: { x: 0, y: 0, z: 0, w: 1 } } };
    },
  };
}

function fakeHost() {
  let session: (XRSessionLike & Record<string, unknown>) | null = null;
  const frameCbs = new Set<(f: XRFrameLike, r: unknown) => void>();
  const sessionCbs = new Set<(s: XRSessionLike | null) => void>();
  const host: StashXRHost = {
    get session() {
      return session;
    },
    refSpace: REF,
    onSession(cb) {
      sessionCbs.add(cb);
      return () => void sessionCbs.delete(cb);
    },
    onFrame(cb) {
      frameCbs.add(cb);
      return () => void frameCbs.delete(cb);
    },
    screen: () => null,
  };
  return {
    host,
    start(s: XRSessionLike & Record<string, unknown>) {
      session = s;
      for (const cb of sessionCbs) cb(s);
    },
    end() {
      session = null;
      for (const cb of sessionCbs) cb(null);
    },
    frame(f: XRFrameLike) {
      for (const cb of frameCbs) cb(f, REF);
    },
    listeners: () => frameCbs.size,
  };
}

const noTimers = { setTimeout: () => 0, clearTimeout: () => undefined };
const handsSession = (features?: string[]) => ({
  inputSources: [
    { handedness: "left", hand: fakeHand("left"), targetRayMode: "tracked-pointer", targetRaySpace: {} },
    { handedness: "right", hand: fakeHand("right"), targetRayMode: "tracked-pointer", targetRaySpace: {} },
  ],
  ...(features ? { enabledFeatures: features } : {}),
});

describe("readXRSnapshot", () => {
  it("reads the viewer pose and every joint used", () => {
    const f = fakeFrame(handsSession(), { wrist: { right: { x: 0.1, y: 0.6, z: -0.3 } } });
    const s = readXRSnapshot(f, REF, 5);
    assert.equal(s.t, 5);
    assert.deepEqual(s.head?.position, { x: 0, y: 1.2, z: 0 });
    assert.equal(s.left, undefined);
    assert.deepEqual(s.right?.wrist, { x: 0.1, y: 0.6, z: -0.3 });
    assert.deepEqual(Object.keys(s.right!).sort(), Object.keys(XR_JOINTS).sort());
  });
  it("controllers (no hand) give no hands; a throwing pose gives no head", () => {
    const f = fakeFrame({ inputSources: [{ handedness: "right", targetRayMode: "tracked-pointer", targetRaySpace: {} }] });
    f.getViewerPose = () => {
      throw new Error("lost");
    };
    const s = readXRSnapshot(f, REF, 0);
    assert.equal(s.head, undefined);
    assert.equal(s.right, undefined);
  });
});

describe("xrHandsState", () => {
  const h = fakeHost();
  it("follows host, session and the hand-tracking feature", () => {
    assert.equal(xrHandsState(undefined, undefined, 0, 2000), "no-host");
    assert.equal(xrHandsState(h.host, undefined, 0, 2000), "no-session");
    h.start(handsSession(["local-floor"]));
    assert.equal(xrHandsState(h.host, 0, 0, 2000), "no-hand-tracking");
    h.start(handsSession(["local-floor", "hand-tracking"]));
    assert.equal(xrHandsState(h.host, undefined, 0, 2000), "hands");
  });
  it("without enabledFeatures: hands seen recently", () => {
    h.start(handsSession());
    assert.equal(xrHandsState(h.host, undefined, 0, 2000), "no-hand-tracking");
    assert.equal(xrHandsState(h.host, 1000, 2500, 2000), "hands");
    assert.equal(xrHandsState(h.host, 1000, 3500, 2000), "no-hand-tracking");
  });
});

describe("createXRViewer", () => {
  it("hands frames to subscribers while a hand-tracking session runs, throttled", () => {
    const h = fakeHost();
    let now = 0;
    const v = createXRViewer({ host: () => h.host, window: { addEventListener() {}, removeEventListener() {} }, now: () => now, timers: noTimers, maxHz: 30 });
    const got: ViewerFrame[] = [];
    let changes = 0;
    v.subscribe((f) => got.push(f));
    v.onChange(() => changes++);
    v.start();
    assert.equal(v.state(), "no-session");
    assert.equal(v.live(), false);

    h.start(handsSession(["hand-tracking"]));
    assert.equal(v.live(), true);
    const frame = fakeFrame(handsSession(["hand-tracking"]), { wrist: { right: { x: 0.15, y: 0.6, z: -0.3 } } });
    for (now = 0; now < 1000; now += 1000 / 90) h.frame(frame);
    assert.ok(got.length >= 28 && got.length <= 31, String(got.length));
    const f = got[got.length - 1]!;
    assert.equal(f.facePresent, true);
    assert.ok(f.xr?.hands.right);
    assert.equal(v.latest(), f);

    h.end();
    assert.equal(v.live(), false);
    assert.equal(v.latest(), null);
    const before = got.length;
    h.frame(frame);
    assert.equal(got.length, before);
    assert.ok(changes >= 2);

    v.stop();
    assert.equal(h.listeners(), 0);
  });
  it("a session without the feature stays off until hands show (no enabledFeatures)", () => {
    const h = fakeHost();
    let now = 0;
    const v = createXRViewer({ host: () => h.host, window: { addEventListener() {}, removeEventListener() {} }, now: () => now, timers: noTimers });
    const got: ViewerFrame[] = [];
    v.subscribe((f) => got.push(f));
    v.start();
    h.start(handsSession());
    now = 100;
    h.frame(fakeFrame(handsSession(), {}));
    assert.equal(got.length, 0);
    assert.equal(v.state(), "no-hand-tracking");
    now = 200;
    h.frame(fakeFrame(handsSession(), { wrist: { left: { x: -0.15, y: 0.6, z: -0.3 } } }));
    assert.equal(got.length, 1);
    assert.equal(v.state(), "hands");
    v.stop();
  });
});
