import { test } from "node:test";
import assert from "node:assert/strict";
import { TOBII_AREAS_KEY, areaFromSetup, areaSize, loadArea, plausibleArea, sameArea, saveArea, sizeFromDiagonal } from "../../src/gaze/displayArea.ts";
import { maxSpreadFor } from "../../src/gaze/calibration.ts";
import { initialFields, linedUp, readSetup, sizeText, withDiagonal, withLinedUp, writeFailure } from "../../src/player/displaySetup.ts";

const UHD = { x: -3840, y: 0, width: 3840, height: 2160 };
const area = areaFromSetup({ widthMm: 600, heightMm: 337.5, gapMm: 10, offsetMm: 0 });
const box = (w: number, h: number) => areaFromSetup({ widthMm: w, heightMm: h, gapMm: 0, offsetMm: 0 });

class Mem {
  m = new Map<string, string>();
  getItem = (k: string) => this.m.get(k) ?? null;
  setItem = (k: string, v: string) => void this.m.set(k, v);
}

test("plausibleArea: displays, not a reset tracker's few mm or nonsense", () => {
  for (const c of [area, box(300, 170), box(340, 600), box(1200, 340)]) assert.equal(plausibleArea(c), true, sizeText(c));
  for (const c of [box(4, 4), box(0, 0), box(600, 40), box(5000, 2800), box(900, 60)]) assert.equal(plausibleArea(c), false, sizeText(c));
  assert.equal(plausibleArea({ ...area, tl: { x: Number.NaN, y: 0, z: 0 } }), false);
  assert.equal(plausibleArea({ ...area, bl: { x: 0, y: 10, z: 0 } }), false, "not a rectangle");
  // tilted back with the display
  assert.equal(plausibleArea({ ...area, tl: { ...area.tl, z: -60 }, tr: { ...area.tr, z: -60 } }), true);
});

test("areaFromSetup puts the display above the tracker", () => {
  assert.deepEqual(area, { tl: { x: -300, y: 347.5, z: 0 }, tr: { x: 300, y: 347.5, z: 0 }, bl: { x: -300, y: 10, z: 0 } });
  // tracker 50 mm right of the middle: the display reaches further left
  assert.equal(areaFromSetup({ widthMm: 600, heightMm: 340, gapMm: 10, offsetMm: 50 }).tl.x, -350);
  const { widthMm, heightMm } = sizeFromDiagonal(27, UHD);
  assert.ok(Math.abs(widthMm - 597.7) < 0.1 && Math.abs(heightMm - 336.2) < 0.1);
});

test("areas are kept per display and broken entries ignored", () => {
  const s = new Mem();
  const main = { x: 0, y: 0, width: 1920, height: 1080 };
  assert.equal(saveArea(UHD, area, s), true);
  assert.equal(saveArea(main, box(520, 290), s), true);
  assert.deepEqual(loadArea({ ...UHD, y: 25 }, s), area, "a menu bar more or less");
  saveArea(UHD, box(700, 394), s);
  assert.deepEqual(areaSize(loadArea(UHD, s)!), { width: 700, height: 394 });
  assert.deepEqual(areaSize(loadArea(main, s)!), { width: 520, height: 290 });
  s.setItem(TOBII_AREAS_KEY, JSON.stringify([{ display: UHD, corners: box(4, 4) }, { display: UHD }, null]));
  assert.equal(loadArea(UHD, s), undefined);
  s.setItem(TOBII_AREAS_KEY, "{");
  assert.equal(loadArea(UHD, s), undefined);
  assert.equal(saveArea(UHD, area, undefined), false);
  assert.equal(sameArea(area, { ...area, bl: { ...area.bl, y: 10.2 } }), true);
  assert.equal(sameArea(area, box(600, 337.5)), false);
});

test("the setup form: fields to corners, with errors in plain words", () => {
  const empty = initialFields(box(4, 4), UHD);
  assert.deepEqual([empty.widthMm, empty.gapMm, empty.offsetMm], ["", "10", "0"]);
  assert.deepEqual(readSetup(empty, UHD), { error: "Enter the picture's width and height in mm." });
  const f = withDiagonal(empty, "27", UHD);
  assert.deepEqual([f.widthMm, f.heightMm], ["597.7", "336.2"]);
  const ok = readSetup(f, UHD);
  assert.ok("corners" in ok && ok.warning === undefined);
  const round = initialFields(areaFromSetup({ widthMm: 600, heightMm: 337.5, gapMm: 12, offsetMm: -20 }), UHD);
  assert.deepEqual([round.widthMm, round.heightMm, round.gapMm, round.offsetMm], ["600", "337.5", "12", "-20"]);
  assert.ok("error" in readSetup({ ...f, widthMm: "60", heightMm: "34" }, UHD), "cm");
  assert.ok("error" in readSetup({ ...f, gapMm: "" }, UHD));
  const comma = readSetup({ ...f, widthMm: "597,7" }, UHD);
  assert.ok("corners" in comma);
  const other = readSetup({ ...f, widthMm: "800" }, UHD);
  assert.ok("corners" in other && /another shape/.test(other.warning!));
});

test("a 599×340 mm display at -2560,-320, 2560×1440 points", () => {
  const lg = { x: -2560, y: -320, width: 2560, height: 1440 };
  const r = readSetup({ ...initialFields(box(4, 4), lg), widthMm: "599", heightMm: "340" }, lg);
  assert.ok("corners" in r && r.warning === undefined);
  assert.deepEqual(r.corners, { tl: { x: -299.5, y: 350, z: 0 }, tr: { x: 299.5, y: 350, z: 0 }, bl: { x: -299.5, y: 10, z: 0 } });
  const s = new Mem();
  saveArea({ ...lg, y: -295 }, r.corners, s); // saved from a window: menu bar
  assert.deepEqual(loadArea(lg, s), r.corners);
  assert.equal(loadArea({ x: 0, y: 0, width: 1792, height: 1120 }, s), undefined, "not for the built-in display");
  const report = writeFailure({ reason: "ignored", tracker: "EyeChip", sent: r.corners, before: box(4, 4), held: box(4, 4) });
  assert.match(report, /^Tracker: EyeChip$/m);
  assert.match(report, /^Written: 599×340 mm, top left -299\.5, 350, 0 /m);
  assert.match(report, /^Now held: 4×4 mm, top left -2, 4, 0 /m);
});

test("two lines over the marks and one known length give the size and the position", () => {
  const lg = { width: 2560, height: 1440 };
  const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 0.05, `${a} != ${b}`);
  // marks 180 mm apart on a 600 mm wide picture, the tracker 30 mm right of its middle
  const lines = { a: 0.4, b: 0.7 };
  for (const known of [{ of: "marks", mm: "180" }, { of: "width", mm: "600" }] as const) {
    const l = linedUp(lines, known, lg)!;
    near(l.marksMm, 180);
    near(l.widthMm, 600);
    near(l.heightMm, 337.5);
    near(l.offsetMm, 30);
    assert.deepEqual(linedUp({ a: lines.b, b: lines.a }, known, lg), l, "the lines may be swapped");
    const r = readSetup(withLinedUp(initialFields(undefined, lg), l), lg);
    assert.ok("corners" in r && r.warning === undefined);
    near(r.corners.tl.x, -330);
    near(r.corners.tr.x, 270);
    near(r.corners.bl.y, 10);
  }
  assert.equal(linedUp(lines, { of: "marks", mm: "" }, lg), undefined);
  assert.equal(linedUp({ a: 0.5, b: 0.5 }, { of: "marks", mm: "180" }, lg), undefined);
});

test("the allowed scatter grows with the display's CSS width", () => {
  assert.equal(maxSpreadFor(1280), 50);
  assert.equal(maxSpreadFor(1920), 50);
  assert.equal(maxSpreadFor(3840), 100);
});
