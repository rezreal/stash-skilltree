import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  intersectScreen,
  poseRay,
  rotate,
  type Quat,
  type XRScreenPlane,
} from "../../src/gaze/xrMath.ts";

const close = (a: number, b: number, eps = 1e-9) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

/** rotation of `deg` about the unit axis */
function quat(axis: { x: number; y: number; z: number }, deg: number): Quat {
  const h = (deg * Math.PI) / 360;
  return { x: axis.x * Math.sin(h), y: axis.y * Math.sin(h), z: axis.z * Math.sin(h), w: Math.cos(h) };
}
const Y = { x: 0, y: 1, z: 0 };
const X = { x: 1, y: 0, z: 0 };
const IDENT: Quat = { x: 0, y: 0, z: 0, w: 1 };

/** 1.6 m × 0.9 m screen, centre 2 m ahead at eye height 1.6 m, facing the viewer */
const SCREEN: XRScreenPlane = {
  origin: { x: 0, y: 1.6, z: -2 },
  right: { x: 1, y: 0, z: 0 },
  up: { x: 0, y: 1, z: 0 },
  widthM: 1.6,
  heightM: 0.9,
};
const EYE = { x: 0, y: 1.6, z: 0 };

describe("rotate / poseRay", () => {
  it("identity looks down -Z, yaw left turns towards -X", () => {
    const r = poseRay(EYE, IDENT);
    assert.deepEqual(r.dir, { x: 0, y: 0, z: -1 });
    const left = rotate(quat(Y, 90), { x: 0, y: 0, z: -1 });
    close(left.x, -1);
    close(left.z, 0);
  });
});

describe("intersectScreen", () => {
  it("looking straight ahead hits the centre at 2 m", () => {
    const h = intersectScreen(poseRay(EYE, IDENT), SCREEN);
    assert.ok(h.hit);
    close(h.u, 0.5);
    close(h.v, 0.5);
    close(h.distance, 2);
  });

  it("u grows to the right, v grows downwards (screen order)", () => {
    // turn right by atan(0.4/2): hits x = +0.4 -> u = 0.75
    const yaw = (Math.atan(0.4 / 2) * 180) / Math.PI;
    const h = intersectScreen(poseRay(EYE, quat(Y, -yaw)), SCREEN);
    assert.ok(h.hit);
    close(h.u, 0.75);
    close(h.v, 0.5);
    // look down by atan(0.225/2): y = -0.225 -> v = 0.75
    const pitch = (Math.atan(0.225 / 2) * 180) / Math.PI;
    const d = intersectScreen(poseRay(EYE, quat(X, -pitch)), SCREEN);
    assert.ok(d.hit);
    close(d.u, 0.5);
    close(d.v, 0.75);
  });

  it("handles an off-centre viewer and non-unit axes", () => {
    const screen = { ...SCREEN, right: { x: 3, y: 0, z: 0 }, up: { x: 0, y: 0.5, z: 0 } };
    const h = intersectScreen(poseRay({ x: -0.8, y: 1.6 + 0.45, z: 1 }, IDENT), screen);
    assert.ok(h.hit);
    close(h.u, 0); // left edge
    close(h.v, 0); // top edge
    close(h.distance, 3);
  });

  it("a rotated screen (to the viewer's right, facing them) is hit when turning to it", () => {
    // screen 2 m to the right (+X), facing -X: right = -Z... its right points away from viewer's forward
    const screen: XRScreenPlane = {
      origin: { x: 2, y: 1.6, z: 0 },
      right: { x: 0, y: 0, z: 1 },
      up: { x: 0, y: 1, z: 0 },
      widthM: 1,
      heightM: 1,
    };
    const h = intersectScreen(poseRay(EYE, quat(Y, -90)), screen);
    assert.ok(h.hit);
    close(h.u, 0.5);
    close(h.v, 0.5);
  });

  it("points beyond the edges are reported outside 0..1", () => {
    const h = intersectScreen(poseRay(EYE, quat(Y, -45)), SCREEN);
    assert.ok(h.hit);
    close(h.u, 0.5 + 2 / 1.6);
  });

  it("misses: looking away (behind), parallel, degenerate screens", () => {
    assert.deepEqual(intersectScreen(poseRay(EYE, quat(Y, 180)), SCREEN), { hit: false, reason: "behind" });
    assert.deepEqual(intersectScreen(poseRay(EYE, quat(Y, 90)), SCREEN), { hit: false, reason: "parallel" });
    assert.deepEqual(intersectScreen(poseRay(EYE, IDENT), { ...SCREEN, widthM: 0 }), { hit: false, reason: "degenerate" });
    assert.deepEqual(
      intersectScreen(poseRay(EYE, IDENT), { ...SCREEN, up: { x: 1, y: 0, z: 0 } }),
      { hit: false, reason: "degenerate" },
    );
    assert.deepEqual(
      intersectScreen({ origin: { x: Number.NaN, y: 0, z: 0 }, dir: { x: 0, y: 0, z: -1 } }, SCREEN),
      { hit: false, reason: "degenerate" },
    );
  });
});
