// The vendored SDK against a simulated tracker, alone and under createTobiiSource.
import { after, before, describe, it } from "node:test";
import assert from "node:assert/strict";
import { areaFromSetup, saveArea } from "../../src/gaze/displayArea.ts";
import { createTobiiSource, loadDeviceCalibration, storeDeviceCalibration, type StorageLike, type TobiiSdk, type UsbLike } from "../../src/gaze/tobii.ts";
import { areaPayload, loadSdk, OP, REJECTED, SimTracker } from "./simTracker.ts";

const log = console.log;
const warn = console.warn;
let sdk: Awaited<ReturnType<typeof loadSdk>>;
before(async () => {
  console.log = () => undefined; // the SDK logs every request
  console.warn = () => undefined;
  sdk = await loadSdk();
});
after(() => {
  console.log = log;
  console.warn = warn;
});

const open = (sim: SimTracker) => sdk.UsbSource.create({ transport: sim, wasmBytes: sdk.wasmBytes(), requestTimeoutMs: 200 });
const AREA = areaFromSetup({ widthMm: 600, heightMm: 340, gapMm: 10, offsetMm: 0 });

function memory(): StorageLike {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k) };
}

async function tracker(sim: SimTracker, storage: StorageLike | null = null) {
  const device = { vendorId: 0x2104, productId: 0x0313 };
  const source = createTobiiSource({
    usb: { getDevices: async () => [device], addEventListener() {}, removeEventListener() {} } as unknown as UsbLike,
    sdk: { Tobii: { fromUsb: () => open(sim) } } as unknown as TobiiSdk,
    display: () => ({ x: -3840, y: 0, width: 3840, height: 2160 }),
    storage,
  });
  await source.connect();
  return source;
}

describe("the display area on the wire", () => {
  it("reads a reset tracker's area as it is, and reads back what a set left", async () => {
    const sim = new SimTracker();
    const src = await open(sim);
    assert.deepEqual(src.displayArea, { tl: { x: -2, y: 4, z: 0 }, tr: { x: 2, y: 4, z: 0 }, bl: { x: -2, y: 0, z: 0 } });
    assert.equal(sim.ops.includes(OP.setArea), false, "connecting doesn't write");
    await src.setDisplayAreaCorners(AREA);
    assert.deepEqual(src.displayArea, AREA, "not the area from before the set");
    await src.close();
  });

  it("fails when the tracker rejects the area", async () => {
    const sim = new SimTracker();
    const src = await open(sim);
    sim.status.set(OP.setArea, REJECTED);
    await assert.rejects(src.setDisplayAreaCorners(AREA), { name: "TtpStatusError", message: /display area \(status 0x20000502\)/ });
    await src.close();
  });

  it("without an ack, falls back on reading the area back", async () => {
    const sim = new SimTracker();
    const source = await tracker(sim);
    sim.silent.add(OP.setArea);
    await assert.rejects(source.setDisplayArea!(AREA), /kept other values/);
    assert.equal(source.status().displayUnset, true);
    sim.silent.clear();
    await source.setDisplayArea!(AREA);
    assert.deepEqual(source.status().displayMm, { width: 600, height: 340 });
    source.disconnect();
  });
});

describe("the tracker's own calibration on the wire", () => {
  it("survives a power cycle: area back first, then the calibration made with it", async () => {
    const sim = new SimTracker();
    const storage = memory();
    const source = await tracker(sim, storage);
    saveArea({ x: -3840, y: 0, width: 3840, height: 2160 }, await source.setDisplayArea!(AREA), storage);
    await source.deviceCalibration!.start();
    await source.deviceCalibration!.finish();
    await source.deviceCalibration!.commit();
    source.disconnect();

    const cycled = new SimTracker();
    const again = await tracker(cycled, storage);
    assert.deepEqual(again.status().displayMm, { width: 600, height: 340 });
    assert.deepEqual([...cycled.calibration], [1, 2, 3]);
    assert.ok(cycled.ops.indexOf(OP.setArea) < cycled.ops.indexOf(OP.calUpload));
    again.disconnect();
  });

  it("commit stores the new one, rollback uploads the old one again", async () => {
    const sim = new SimTracker();
    sim.area = areaPayload(600, 340);
    const storage = memory();
    const source = await tracker(sim, storage);
    const cal = source.deviceCalibration!;
    const measure = async () => {
      await cal.start();
      assert.equal(await cal.addPoint(0.5, 0.5), true);
      await cal.finish();
      assert.deepEqual([...sim.calibration], [1, 2, 3]);
    };
    await measure();
    assert.equal(await cal.rollback(), "restored");
    assert.deepEqual([...sim.calibration], [5, 5, 5]);
    assert.equal(loadDeviceCalibration(storage), undefined);
    await measure();
    assert.equal(await cal.commit(), true);
    assert.deepEqual([...loadDeviceCalibration(storage)!.blob], [1, 2, 3]);
    source.disconnect();
  });

  it("a rejected point is no longer taken for an accepted one", async () => {
    const sim = new SimTracker();
    sim.area = areaPayload(600, 340);
    const source = await tracker(sim);
    await source.deviceCalibration!.start();
    sim.status.set(OP.calAdd, REJECTED);
    assert.equal(await source.deviceCalibration!.addPoint(0.5, 0.5), false);
    sim.status.set(OP.calCompute, REJECTED);
    await assert.rejects(source.deviceCalibration!.finish(), /rejected the calibration points/);
    source.disconnect();
  });

  it("closes a session left open before starting; reports a rejected upload", async () => {
    const sim = new SimTracker();
    const src = await open(sim);
    sim.ops = [];
    sim.status.set(OP.calStart, REJECTED);
    await assert.rejects(src.startCalibration(), /rejected the start/);
    assert.deepEqual(sim.ops.filter((o) => o === OP.calStart || o === OP.calStop), [OP.calStart, OP.calStop, OP.calStart]);
    sim.status.set(OP.calUpload, REJECTED);
    await assert.rejects(src.calApply(new Uint8Array([8])), /rejected the stored calibration/);
    await assert.rejects(src.calApply(new Uint8Array(4_000_000)), /too large/);
    await src.close();

    const storage = memory();
    sim.area = areaPayload(600, 340);
    storeDeviceCalibration({ blob: new Uint8Array([8]), area: areaFromSetup({ widthMm: 600, heightMm: 340, gapMm: 0, offsetMm: 0 }) }, storage);
    const source = await tracker(sim, storage);
    assert.match(source.status().message!, /couldn't be applied/);
    source.disconnect();
  });
});
