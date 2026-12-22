// The real tracker: Tobii 4C / ET5 / IS5 over WebUSB through the vendored
// tobiifree SDK (vendor/tobiifree). The SDK is loaded lazily on the first
// connect and can be injected (tests use a fake; no real USB).
//
// Samples: the SDK's gaze_point_2d_norm is in [0,1]² of the display the
// tracker is set up for. We scale it to device px of that display and report
// its place on the virtual desktop as status().screen, which
// screenToViewport() adds. The tracker can't say which display that is:
// display() does (default: the one the browser window is on).

import type { Source as SdkSource, GazeSample as SdkGazeSample } from "../../vendor/tobiifree/sdk/src/index.ts";
import { windowDisplay } from "./display.ts";
import { areaSize, isCorners, loadArea, plausibleArea, sameArea } from "./displayArea.ts";
import { createListeners, createRateCounter, defaultNow } from "./rate.ts";
import type { DeviceCalibration, DisplayCorners, GazeSample, GazeSource, GazeStatus, ScreenRect } from "./types.ts";

/** What we use of the SDK module (vendor/tobiifree/sdk/src/index.ts). */
export interface TobiiSdk {
  Tobii: { fromUsb(opts?: { device?: USBDevice }): Promise<SdkSource> };
}

/** What we use of navigator.usb (a real USB object fits). */
export type UsbLike = Pick<USB, "getDevices" | "requestDevice" | "addEventListener" | "removeEventListener">;

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface TobiiSourceOptions {
  /** default navigator.usb */
  usb?: UsbLike;
  now?: () => number;
  /** the tracked display in CSS px on the virtual desktop, default windowDisplay() */
  display?: () => ScreenRect;
  /** the SDK module or a loader for it, default a lazy import of the vendored SDK */
  sdk?: TobiiSdk | (() => Promise<TobiiSdk>);
  /** where the device calibration blob is kept; null = don't store or apply. Default localStorage */
  storage?: StorageLike | null;
}

// Same list as vendor/tobiifree/sdk/src/webusb.ts TOBII_USB_FILTERS (ET5 runtime, 4C, IS5).
export const TOBII_USB_FILTERS: USBDeviceFilter[] = [0x0313, 0x0127, 0x031e].map((productId) => ({
  vendorId: 0x2104,
  productId,
}));

export const TOBII_CALIBRATION_KEY = "skilltree.tobiiCalibration";

function isTobii(d: USBDevice): boolean {
  return TOBII_USB_FILTERS.some((f) => f.vendorId === d.vendorId && f.productId === d.productId);
}

function navigatorUsb(): UsbLike | undefined {
  const nav = globalThis.navigator as (Navigator & { usb?: USB }) | undefined;
  return nav?.usb;
}

/** True when the browser already has permission for a tracker (connect needs no click). */
export async function tobiiDevicePermitted(usb: UsbLike | undefined = navigatorUsb()): Promise<boolean> {
  if (usb === undefined) return false;
  try {
    return (await usb.getDevices()).some(isTobii);
  } catch {
    return false;
  }
}

// --- stored device calibration ---------------------------------------------------

function defaultStorage(): StorageLike | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(s);
}

function fromBase64(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export interface StoredCalibration {
  blob: Uint8Array;
  /**
   * The display area it was made with: it is only right on that one. null =
   * the tracker reported none; absent = stored by 0.11.0 or older, which didn't record it.
   */
  area?: DisplayCorners | null;
}

/** Saves the tracker's calibration with the area it was made with. False when storage is unavailable or full. */
export function storeDeviceCalibration(c: StoredCalibration, storage: StorageLike | undefined = defaultStorage()): boolean {
  if (storage === undefined) return false;
  try {
    storage.setItem(TOBII_CALIBRATION_KEY, JSON.stringify({ v: 2, area: c.area, blob: toBase64(c.blob) }));
    return true;
  } catch {
    return false;
  }
}

/** The stored calibration, undefined when there is none or it is unreadable. */
export function loadDeviceCalibration(storage: StorageLike | undefined = defaultStorage()): StoredCalibration | undefined {
  if (storage === undefined) return undefined;
  try {
    const raw = storage.getItem(TOBII_CALIBRATION_KEY);
    if (raw === null || raw === "") return undefined;
    // older versions stored the bare base64
    const o = (raw.startsWith("{") ? JSON.parse(raw) : { blob: raw }) as { blob: string; area?: unknown };
    const blob = fromBase64(o.blob);
    if (blob.length === 0) return undefined;
    return o.area === null || isCorners(o.area) ? { blob, area: o.area } : { blob };
  } catch {
    return undefined;
  }
}

/** Made with the area the tracker holds now (or neither is known to the tracker). */
function madeWith(c: StoredCalibration, held: DisplayCorners | null): boolean {
  if (c.area === undefined) return false;
  return c.area === null || held === null ? c.area === held : sameArea(c.area, held);
}

export function clearDeviceCalibration(storage: StorageLike | undefined = defaultStorage()): void {
  try {
    storage?.removeItem(TOBII_CALIBRATION_KEY);
  } catch {
    // ignore
  }
}

// --- error messages ------------------------------------------------------------------

function errName(e: unknown): string {
  return typeof e === "object" && e !== null && "name" in e ? String((e as { name: unknown }).name) : "";
}

function errMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export const MSG_NO_WEBUSB =
  "WebUSB is not available. Use Chrome or Edge, and open stash over https or http://localhost.";
export const MSG_NEEDS_CLICK =
  "Click Connect to choose the eye tracker: the browser shows its USB device picker only after a click.";
export const MSG_NOT_CHOSEN = "No eye tracker chosen. Plug in the Tobii tracker and pick it in the browser's device list.";
export const MSG_AREA_RESTORED = "The tracker had lost its display setup; the one saved for this display was written back.";
export const MSG_CALIBRATION_FAILED = "The stored tracker calibration couldn't be applied; please calibrate again.";
export const MSG_CALIBRATION_OTHER_AREA =
  "The stored tracker calibration wasn't made with the tracker's current display setup, so it isn't used; please calibrate again.";
export const MSG_IN_USE =
  "The eye tracker is in use by another browser tab or program. Close that and connect again. " +
  "On Windows it is usually Tobii's own services (Tobii Service / Tobii Experience): stop them first.";

/** Status message for a failure while picking the device. */
export function pickErrorMessage(e: unknown): string {
  const name = errName(e);
  if (name === "SecurityError" || /user gesture/i.test(errMessage(e))) return MSG_NEEDS_CLICK;
  if (name === "NotFoundError") return MSG_NOT_CHOSEN;
  return `Couldn't access USB devices: ${errMessage(e)}`;
}

/** Status message for a failure while opening/claiming the device or the handshake. */
export function openErrorMessage(e: unknown): string {
  const name = errName(e);
  const msg = errMessage(e);
  if (name === "SecurityError" || name === "NetworkError" || /claim|access denied|busy|in use/i.test(msg)) return MSG_IN_USE;
  return `The eye tracker failed to start: ${msg}`;
}

// --- source ------------------------------------------------------------------------------

function defaultDisplay(): ScreenRect {
  return globalThis.window === undefined ? { x: 0, y: 0, width: 1920, height: 1080 } : windowDisplay();
}

function sameRect(a: ScreenRect | undefined, b: ScreenRect): boolean {
  return a !== undefined && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** what the tracker's display area says, as status fields */
function areaStatus(area: DisplayCorners | null): Pick<GazeStatus, "displayMm" | "displayArea" | "displayUnset"> {
  if (area === null) return {};
  return plausibleArea(area) ? { displayArea: area, displayMm: areaSize(area) } : { displayArea: area, displayUnset: true };
}

async function defaultSdk(): Promise<TobiiSdk> {
  return import("../../vendor/tobiifree/sdk/src/index.ts");
}

/** how long presence outlasts the last detected eye (closed eyes, blinks) */
export const PRESENCE_HOLD_MS = 4000;

export function createTobiiSource(opts: TobiiSourceOptions = {}): GazeSource {
  const now = opts.now ?? defaultNow;
  const display = opts.display ?? defaultDisplay;
  const storage = opts.storage === null ? undefined : (opts.storage ?? defaultStorage());

  const samples = createListeners<GazeSample>();
  const statuses = createListeners<GazeStatus>();
  const rate = createRateCounter();

  let st: GazeStatus = { kind: "tobii", connection: "disconnected" };
  let src: SdkSource | undefined;
  let device: USBDevice | undefined;
  let usb: UsbLike | undefined;
  let unsubscribe: (() => void) | undefined;
  let pending: Promise<void> | undefined;
  /** bumped by disconnect so a connect in flight knows it was cancelled */
  let generation = 0;
  let lastStatusEmit = -Infinity;
  let lastEyeSeen = -Infinity;
  /** a device calibration that is neither committed nor rolled back */
  let session: { previous?: Uint8Array; finished?: StoredCalibration } | undefined;
  /** calibration and setup requests run one after the other */
  let queue: Promise<unknown> = Promise.resolve();

  // not loadDeviceCalibration(storage): undefined would mean localStorage there
  function loadStored(): StoredCalibration | undefined {
    return storage !== undefined ? loadDeviceCalibration(storage) : undefined;
  }

  function setStatus(next: GazeStatus): void {
    st = next;
    lastStatusEmit = now();
    statuses.emit(status());
  }

  /** the tracked display in device px */
  function screenRect(): ScreenRect {
    const dpr = globalThis.devicePixelRatio || 1;
    const d = display();
    return { x: d.x * dpr, y: d.y * dpr, width: d.width * dpr, height: d.height * dpr };
  }

  function status(): GazeStatus {
    const out: GazeStatus = { ...st };
    if (st.connection === "connected") {
      out.rate = rate.rate(now());
      out.screen = screenRect();
    }
    return out;
  }

  const onUsbDisconnect = (e: Event): void => {
    const d = (e as USBConnectionEvent).device;
    if (device !== undefined && d === device) {
      teardown();
      setStatus({ kind: "tobii", connection: "disconnected", message: "The eye tracker was unplugged." });
    }
  };

  function teardown(): void {
    unsubscribe?.();
    unsubscribe = undefined;
    usb?.removeEventListener("disconnect", onUsbDisconnect);
    const s = src;
    src = undefined;
    device = undefined;
    session = undefined; // the next connect applies the stored calibration
    rate.reset();
    if (s !== undefined) s.close().catch(() => {});
  }

  function onGaze(g: SdkGazeSample): void {
    const t = now();
    const norm = g.gaze_point_2d_norm;
    const eyeL = g.validity_L === 0;
    const eyeR = g.validity_R === 0;
    const hasNorm = norm !== undefined && Number.isFinite(norm.x) && Number.isFinite(norm.y);
    const screen = screenRect();
    // the window moved, went fullscreen or was zoomed: samples are mapped with the reported screen
    if (st.connection === "connected" && !sameRect(st.screen, screen)) setStatus({ ...st, screen });
    const valid = (eyeL || eyeR) && hasNorm;
    const x = hasNorm ? norm.x * screen.width : Number.NaN;
    const y = hasNorm ? norm.y * screen.height : Number.NaN;
    rate.add(t);
    const at = eyeL ? g.eye_origin_L_mm : eyeR ? g.eye_origin_R_mm : undefined;
    const distanceMm = at ? Math.hypot(at.x, at.y, at.z) : Number.NaN;
    samples.emit({ t, x, y, valid, eyes: { left: eyeL, right: eyeR, ...(distanceMm > 0 ? { distanceMm } : {}) } });

    // The tracker loses both eyes when they close, so "no eyes" alone would
    // read as the viewer leaving. Presence holds for a few seconds after the
    // last detected eye: closed eyes are "present without gaze", and only a
    // longer absence turns into "not present".
    if (eyeL || eyeR) lastEyeSeen = t;
    const present = eyeL || eyeR || t - lastEyeSeen <= PRESENCE_HOLD_MS;
    if (st.present !== present || st.tracking !== valid || t - lastStatusEmit >= 1000) {
      setStatus({ ...st, present, tracking: valid, screen });
    }
  }

  /** writes the area and resolves with what the tracker holds afterwards; rejects when that differs */
  async function writeArea(s: SdkSource, corners: DisplayCorners): Promise<DisplayCorners> {
    await s.setDisplayAreaCorners(corners);
    const held = await s.getDisplayArea();
    if (!sameArea(held, corners)) throw new Error("The tracker kept other values than the ones written.");
    return held;
  }

  /**
   * A tracker that lost power gets back the area the user once wrote for this
   * display. A plausible area is never touched, and without a saved one the
   * tracker stays "not set up". Resolves with a note for the user.
   */
  async function restoreArea(s: SdkSource): Promise<string | undefined> {
    if (s.displayArea === null || plausibleArea(s.displayArea)) return undefined;
    const area = loadArea(display(), storage);
    if (area === undefined) return undefined;
    try {
      await writeArea(s, area);
      return MSG_AREA_RESTORED;
    } catch (e) {
      console.warn("[skilltree] the saved display setup couldn't be written back", e);
      return `The display setup saved for this display couldn't be written back: ${errMessage(e)} "Display details" shows what the tracker holds.`;
    }
  }

  /** the stored calibration, if it belongs to the area the tracker holds; resolves with what is wrong with it */
  async function applyStored(s: SdkSource): Promise<string | undefined> {
    const stored = loadStored();
    if (stored === undefined) return undefined;
    if (!madeWith(stored, s.displayArea)) return MSG_CALIBRATION_OTHER_AREA;
    try {
      await s.calApply(stored.blob);
      return undefined;
    } catch (e) {
      console.warn("[skilltree] the stored calibration couldn't be applied", e);
      return MSG_CALIBRATION_FAILED;
    }
  }

  async function run(gen: number): Promise<void> {
    usb = opts.usb ?? navigatorUsb();
    if (usb === undefined) {
      setStatus({ kind: "tobii", connection: "error", message: MSG_NO_WEBUSB });
      return;
    }
    setStatus({ kind: "tobii", connection: "connecting", message: "Looking for the eye tracker…" });

    let dev: USBDevice;
    try {
      const known = (await usb.getDevices()).find(isTobii);
      dev = known ?? (await usb.requestDevice({ filters: TOBII_USB_FILTERS }));
    } catch (e) {
      if (gen === generation) setStatus({ kind: "tobii", connection: "error", message: pickErrorMessage(e) });
      return;
    }
    if (gen !== generation) return;

    setStatus({ kind: "tobii", connection: "connecting", message: "Starting the eye tracker…" });
    let s: SdkSource;
    try {
      const sdk = typeof opts.sdk === "function" ? await opts.sdk() : (opts.sdk ?? (await defaultSdk()));
      s = await sdk.Tobii.fromUsb({ device: dev });
    } catch (e) {
      if (gen === generation) setStatus({ kind: "tobii", connection: "error", message: openErrorMessage(e) });
      return;
    }
    if (gen !== generation) {
      s.close().catch(() => {});
      return;
    }

    src = s;
    device = dev;
    usb.addEventListener("disconnect", onUsbDisconnect);
    unsubscribe = s.subscribeToGaze(onGaze);

    const next: GazeStatus = {
      kind: "tobii",
      connection: "connected",
      screen: screenRect(),
    };
    const notes: string[] = [];
    const note = await restoreArea(s);
    if (gen !== generation) return;
    if (note) notes.push(note);
    Object.assign(next, areaStatus(s.displayArea));
    if (dev.productName) next.device = dev.productName;

    const problem = await applyStored(s);
    if (gen !== generation) return;
    if (problem) notes.push(problem);
    if (notes.length > 0) next.message = notes.join(" ");
    setStatus({ ...next, ...(st.present !== undefined ? { present: st.present } : {}), ...(st.tracking !== undefined ? { tracking: st.tracking } : {}) });
  }

  function requireSource(): SdkSource {
    if (src === undefined) throw new Error("The eye tracker is not connected");
    return src;
  }

  function inOrder<T>(work: (s: SdkSource) => Promise<T>): Promise<T> {
    const run = queue.then(() => work(requireSource()));
    queue = run.catch(() => undefined);
    return run;
  }

  /** the calibration in use before a new one: the tracker's own, else the stored one */
  async function currentBlob(s: SdkSource): Promise<Uint8Array | undefined> {
    try {
      const blob = await s.calRetrieve?.(10_000);
      if (blob !== undefined && blob.length > 0) return blob;
    } catch (e) {
      console.warn("[skilltree] couldn't read the tracker's calibration", e);
    }
    const stored = loadStored();
    return stored && madeWith(stored, s.displayArea) ? stored.blob : undefined;
  }

  /** the raw answers of the running or last calibration */
  let answers: string[] = [];
  let stopAnswers: (() => void) | undefined;
  const recordAnswers = (s: SdkSource) => {
    stopAnswers?.();
    answers = [];
    const t0 = Date.now();
    stopAnswers = s.onFrame?.((f) => {
      if (f.magic !== 0x52 || answers.length >= 60) return; // responses only
      const status = f.status === undefined ? "unreadable" : f.status === 0 ? "ok" : `0x${f.status.toString(16)}`;
      answers.push(`${((Date.now() - t0) / 1000).toFixed(2)} s  0x${f.op.toString(16)}  ${status}  ${f.payload.byteLength} bytes`);
    });
  };

  const deviceCalibration: DeviceCalibration = {
    answers: () => [...answers],
    start: () =>
      inOrder(async (s) => {
        if (st.displayUnset) throw new Error("the tracker isn't set up for a display");
        // started again without a decision: what came before the first start still counts
        const previous = session ? session.previous : await currentBlob(s);
        session = { ...(previous ? { previous } : {}) };
        recordAnswers(s);
        await s.startCalibration();
      }),
    addPoint: (xNorm, yNorm) =>
      inOrder(async (s) => {
        try {
          if (answers.length < 60) answers.push(`point ${xNorm.toFixed(3)}, ${yNorm.toFixed(3)}`);
          await s.addCalibrationPoint(xNorm, yNorm);
          return true;
        } catch (e) {
          if (errName(e) !== "TtpStatusError") throw e;
          console.warn("[skilltree] calibration point rejected", e);
          return false;
        }
      }),
    finish: () =>
      inOrder(async (s) => {
        const blob = await s.finishCalibration();
        if (session) session.finished = { blob, area: s.displayArea };
      }),
    commit: () =>
      inOrder(async () => {
        stopAnswers?.();
        const finished = session?.finished;
        session = undefined;
        if (finished === undefined) return true;
        // what was said about the stored one on connect is settled
        const { message: _old, ...rest } = st;
        setStatus(rest);
        return storage !== undefined && storeDeviceCalibration(finished, storage);
      }),
    rollback: async () => {
      // unplugged meanwhile: the next connect applies the stored calibration
      if (src === undefined) return "unchanged";
      return inOrder(async (s) => {
        if (session === undefined) return "unchanged";
        stopAnswers?.();
        const { previous, finished } = session;
        // whether merely starting resets the tracker's model isn't known, so
        // the previous calibration is applied again in any case
        if (finished === undefined) await s.cancelCalibration?.();
        if (previous !== undefined) await s.calApply(previous);
        session = undefined;
        return previous !== undefined ? "restored" : "unknown";
      });
    },
    stored: () => {
      try {
        return !!storage?.getItem(TOBII_CALIBRATION_KEY);
      } catch {
        return false;
      }
    },
    clearStored: () => {
      if (storage !== undefined) clearDeviceCalibration(storage);
      if (st.message === undefined) return;
      const { message: _old, ...rest } = st;
      setStatus(rest);
    },
  };

  function setDisplayArea(corners: DisplayCorners): Promise<DisplayCorners> {
    return inOrder(async (s) => {
      if (!plausibleArea(corners)) throw new Error("These values can't be a display.");
      let problem: string | undefined;
      try {
        const held = await writeArea(s, corners);
        // a tracker that lost its area lost its calibration too: area first, then the calibration
        problem = await applyStored(s);
        return held;
      } finally {
        // after a failure too: show what the tracker holds as far as it is known
        const { displayMm: _mm, displayArea: _area, displayUnset: _unset, message: _message, ...rest } = st;
        if (src === s) setStatus({ ...rest, ...areaStatus(s.displayArea), ...(problem ? { message: problem } : {}) });
      }
    });
  }

  return {
    kind: "tobii",
    deviceCalibration,
    setDisplayArea,
    connect() {
      if (src !== undefined) return Promise.resolve();
      if (pending !== undefined) return pending;
      const gen = ++generation;
      // never rejects: failures end up in status()
      pending = run(gen)
        .catch((e: unknown) => {
          if (gen !== generation) return;
          teardown();
          setStatus({ kind: "tobii", connection: "error", message: openErrorMessage(e) });
        })
        .finally(() => {
          if (gen === generation) pending = undefined;
        });
      return pending;
    },
    disconnect() {
      generation++;
      pending = undefined;
      const was = st.connection;
      teardown();
      if (was !== "disconnected") setStatus({ kind: "tobii", connection: "disconnected" });
    },
    status,
    onSample: (cb) => samples.add(cb),
    onStatus: (cb) => statuses.add(cb),
  };
}
