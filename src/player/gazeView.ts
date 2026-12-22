// View-model helpers for the eye tracker on the play screens: settings,
// which attention signal counts, pause reasons, the header chip and the
// sensors panel. Pure, tested under node --test.
import type {
  GazeAttentionReason,
  GazeAttentionResult,
  GazeConnection,
  GazeSettings,
  GazeSourceKind,
  GazeStatus,
} from "../gaze/types.ts";

// --- settings ---------------------------------------------------------------------

const SOURCES: GazeSettings["source"][] = ["off", "tobii", "webxr", "mouse"];

/** plugin setting gazeSource: off (default) | tobii | webxr | mouse; anything else is off */
export function gazeSettings(raw: Record<string, unknown>): GazeSettings {
  const v = typeof raw.gazeSource === "string" ? raw.gazeSource.trim().toLowerCase() : "";
  const source = SOURCES.find((s) => s === v) ?? "off";
  return { source };
}

/** the choices of the gaze source picker, in the order shown */
export const GAZE_SOURCE_OPTIONS: readonly { value: GazeSettings["source"]; label: string }[] = [
  { value: "off", label: "Off (window focus and activity)" },
  { value: "tobii", label: "Tobii eye tracker (USB)" },
  { value: "webxr", label: "VR headset (head gaze)" },
  { value: "mouse", label: "Mouse (testing)" },
];

export function isGazeSource(v: string): v is GazeSettings["source"] {
  return (SOURCES as string[]).includes(v);
}

/** The whole plugin config with gazeSource set (configurePlugin replaces the map); off removes the key. */
export function withGazeSource(current: Record<string, unknown>, source: GazeSettings["source"]): Record<string, unknown> {
  const out: Record<string, unknown> = { ...current };
  if (source === "off") delete out.gazeSource;
  else out.gazeSource = source;
  return out;
}

const KIND_LABEL: Record<GazeSourceKind, string> = {
  tobii: "Tobii",
  webxr: "VR headset",
  mouse: "Mouse",
};

/** "Eye tracker (Tobii)"; webxr follows the head, not the eyes, and says so */
export function sourceTitle(kind: GazeSourceKind, signal?: GazeStatus["signal"]): string {
  if (kind === "mouse") return "Mouse as gaze (testing)";
  if (kind === "webxr" && signal !== "eyes") return `Head gaze (${KIND_LABEL[kind]})`;
  return `Eye tracker (${KIND_LABEL[kind]})`;
}

export const WEBXR_HINT =
  "Head gaze follows where your head points, not your eyes, so keep the video in the middle of your view. " +
  "It works inside a VR session of the WebXR plugin.";

// --- which signal counts --------------------------------------------------------------

export interface AttentionReading {
  attending: boolean;
  /** gaze while a tracker is connected, otherwise focus + activity */
  source: "gaze" | "fallback";
  /** the gaze classifier's reason; only with source gaze */
  reason?: GazeAttentionReason;
  insideShare?: number;
  /** a tracker is chosen in the settings but not connected: the fallback stands in */
  trackerDown: boolean;
  /** with gaze: the browser window is hidden or not in front (and not fullscreen) */
  background?: boolean;
  /** with gaze: a spiral runs, so only its centre counts (integrations/spiralviz.ts) */
  centre?: boolean;
}

export const INITIAL_READING: AttentionReading = { attending: true, source: "fallback", trackerDown: false };

export interface AttentionChoiceInput {
  /** gazeSource setting is not off */
  selected: boolean;
  connection?: GazeConnection;
  /** classifier verdict over the target rect; undefined without a target */
  gaze?: GazeAttentionResult;
  /** the gaze was judged against a spiral's centre, not the whole video */
  centre?: boolean;
  /** fallbackAttending() for this tick */
  fallback: boolean;
  /** the page's state; with gaze it must be visible and focused (or fullscreen) */
  page?: { visible: boolean; focused: boolean; fullscreen: boolean };
}

/**
 * The source can tell the spiral's centre from the rest of the video. Not a
 * headset: its head gaze is too coarse (the eyes reach the centre without
 * the head), and the spiral isn't drawn on the screen it shows.
 */
export function judgesCentre(status: Pick<GazeStatus, "kind" | "signal">): boolean {
  return status.kind !== "webxr" && status.signal !== "head";
}

/**
 * Gaze decides while the tracker is connected; otherwise (off, never
 * connected, or lost mid-session) the fallback does, so a session never
 * aborts because the tracker went away.
 */
export function chooseAttention(input: AttentionChoiceInput): AttentionReading {
  if (input.connection === "connected" && input.gaze) {
    // looking at where the video would be doesn't count when another window
    // or tab covers it: the page must be in front, or the video fullscreen
    const page = input.page;
    const background = !!page && (!page.visible || (!page.focused && !page.fullscreen));
    const r: AttentionReading = {
      attending: input.gaze.attending && !background,
      source: "gaze",
      reason: input.gaze.reason,
      insideShare: input.gaze.insideShare,
      trackerDown: false,
    };
    if (background) r.background = true;
    if (input.centre) r.centre = true;
    return r;
  }
  return { attending: input.fallback, source: "fallback", trackerDown: input.selected };
}

/** the fields the screens show; a reading only re-renders when one changes */
export function sameReading(a: AttentionReading, b: AttentionReading): boolean {
  return (
    a.attending === b.attending &&
    a.source === b.source &&
    a.reason === b.reason &&
    a.trackerDown === b.trackerDown &&
    !!a.background === !!b.background &&
    !!a.centre === !!b.centre
  );
}

// --- pause and grace texts ----------------------------------------------------------

export interface PauseText {
  title: string;
  hint: string;
}

/** what to do while a spiral runs */
export const SPIRAL_CENTRE_TEXT = "Look at the centre of the spiral";

/** The inattention overlay: why playback paused. */
export function pauseReasonText(r: AttentionReading): PauseText {
  if (r.background) {
    return {
      title: "Paused: window in the background",
      hint: "Bring the browser window back to the front, or watch fullscreen, to continue.",
    };
  }
  if (r.source === "gaze") {
    switch (r.reason) {
      case "no-gaze":
      case "blink":
        return {
          title: "Paused: eyes not tracked",
          hint: "The eye tracker can't see your eyes. Sit in front of the screen and look at the video.",
        };
      case "stale":
        return {
          title: "Paused: tracker stalled",
          hint: "No gaze data is arriving. Check the tracker's cable, or reconnect it in the sensors panel.",
        };
      default:
        if (r.centre) return { title: "Paused: off the centre", hint: `${SPIRAL_CENTRE_TEXT} to continue.` };
        return { title: "Paused: you looked away", hint: "Look back at the video to continue." };
    }
  }
  return { title: "Paused: you looked away", hint: "Come back to the video to continue." };
}

/** The banner during the grace period. */
export function graceText(r: AttentionReading): string {
  if (r.background) return "Browser window in the background";
  if (r.source === "gaze" && (r.reason === "no-gaze" || r.reason === "blink")) return "Eyes not tracked";
  if (r.source === "gaze" && r.reason === "stale") return "Eye tracker stalled";
  return r.centre ? SPIRAL_CENTRE_TEXT : "Look back at the video";
}

// --- header chip -------------------------------------------------------------------------

export interface GazeChipView {
  label: string;
  tone: "blue" | "orange" | "muted" | "red";
  /** connected: the chip opens the calibration; otherwise it shows the hint */
  action: "calibrate" | "hint";
  /** offer a connect button (a click is the user gesture WebUSB pairing needs) */
  canConnect: boolean;
  hint?: string;
}

export const TOBII_HINT =
  "Plug in the tracker and use Chrome or Edge; no Tobii software is needed. If it is installed on Windows, stop the Tobii services " +
  "(Tobii Service and Tobii Experience) first, so the browser can claim the device. " +
  "Then press Connect and pick the tracker; later visits reconnect by themselves.";

export const OFF_HINT =
  "No eye tracker is set up. Choose a gaze source (Tobii, VR headset or mouse) to use one. " +
  "Without one, attention is judged from window focus and activity.";

function notConnectedHint(kind: GazeSourceKind, message: string | undefined): string {
  const base =
    kind === "tobii"
      ? TOBII_HINT
      : kind === "mouse"
        ? "The mouse stands in for gaze, for testing. Press Connect."
        : WEBXR_HINT;
  return message ? `${message} ${base}` : base;
}

/** The sensor status chip in the choice screen header. */
export function gazeChipView(settings: GazeSettings, status: GazeStatus | undefined, calibrated: boolean): GazeChipView {
  if (settings.source === "off" || status === undefined) {
    return { label: "Eye tracker off", tone: "muted", action: "hint", canConnect: false, hint: OFF_HINT };
  }
  const name = status.kind === "mouse" ? "Mouse gaze" : status.kind === "webxr" && status.signal !== "eyes" ? "Head gaze" : "Eye tracker";
  switch (status.connection) {
    case "connected":
      if (status.displayUnset) {
        return { label: `${name} · set up its display`, tone: "orange", action: "calibrate", canConnect: false };
      }
      return {
        label: calibrated ? `${name} connected` : `${name} connected · calibrate`,
        tone: calibrated ? "blue" : "orange",
        action: "calibrate",
        canConnect: false,
      };
    case "connecting":
      return { label: `${name} connecting…`, tone: "muted", action: "hint", canConnect: false, hint: notConnectedHint(status.kind, undefined) };
    case "error":
      return {
        label: `${name} error`,
        tone: "red",
        action: "hint",
        canConnect: status.kind !== "webxr",
        hint: notConnectedHint(status.kind, status.message),
      };
    case "disconnected":
      return {
        label: `${name} disconnected`,
        tone: "orange",
        action: "hint",
        canConnect: status.kind !== "webxr",
        hint: notConnectedHint(status.kind, status.message),
      };
  }
}

// --- sensors panel --------------------------------------------------------------------

const CONNECTION_TEXT: Record<GazeConnection, string> = {
  connected: "connected",
  connecting: "connecting…",
  disconnected: "disconnected",
  error: "error",
};

const REASON_TEXT: Record<GazeAttentionReason, string> = {
  inside: "on the video",
  outside: "looking away",
  blink: "blink",
  "no-gaze": "eyes not tracked",
  stale: "stalled",
};

/** while only a spiral's centre counts */
const CENTRE_REASON_TEXT: Partial<Record<GazeAttentionReason, string>> = {
  inside: "on the spiral's centre",
  outside: "off the spiral's centre",
};

export interface GazeSensorView {
  title: string;
  connection: string;
  connectionTone: "blue" | "orange" | "muted" | "red";
  rate: string;
  presence: string;
  reason: string;
}

/** "62 Hz", "—" when unknown */
export function rateText(rate: number | undefined): string {
  return rate !== undefined && Number.isFinite(rate) ? `${Math.round(rate)} Hz` : "—";
}

export function presenceText(status: Pick<GazeStatus, "present" | "tracking" | "signal">): string {
  if (status.present === false) return "no one in front";
  if (status.tracking === false) return status.signal === "head" ? "not facing the screen" : "eyes not found";
  if (status.present === true) return "present";
  return "—";
}

/** The eye tracker block of the sensors panel. `rate` overrides status.rate (measured locally). */
export function gazeSensorView(status: GazeStatus, reading: AttentionReading, rate?: number): GazeSensorView {
  const connected = status.connection === "connected";
  return {
    title: sourceTitle(status.kind, status.signal),
    connection: status.message && !connected ? `${CONNECTION_TEXT[status.connection]} · ${status.message}` : CONNECTION_TEXT[status.connection],
    connectionTone: connected ? "blue" : status.connection === "error" ? "red" : status.connection === "connecting" ? "muted" : "orange",
    rate: connected ? rateText(rate ?? status.rate) : "—",
    presence: connected ? presenceText(status) : "—",
    reason: reading.source === "gaze" && reading.reason ? ((reading.centre ? CENTRE_REASON_TEXT[reading.reason] : undefined) ?? REASON_TEXT[reading.reason]) : "—",
  };
}

/** "Attention: eye tracker" / "Attention: fallback (focus + activity)" */
export function attentionSourceLabel(r: AttentionReading): string {
  if (r.source === "gaze") return "Attention: eye tracker";
  return r.trackerDown ? "Attention: fallback · tracker not connected" : "Attention: fallback (focus + activity)";
}
