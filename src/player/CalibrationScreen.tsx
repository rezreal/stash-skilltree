// /skilltree/calibrate: gaze calibration. Fullscreen (from the Start click),
// then one dot at a time. With a Tobii tracker the tracker first calibrates
// itself on the points (the source stores that only when the result is saved
// and goes back to the previous calibration otherwise); then the page records the mapped gaze per point, fits the
// affine correction on top, shows the error and offers a check on random
// points before saving. Works with the mouse source too (point at the dots).
import type { Calibration, DeviceCalibration, GazeSample, ViewportPoint } from "../gaze/types.ts";
import { IDENTITY_CALIBRATION } from "../gaze/types.ts";
import { applyCalibration, calibrationPoints, maxSpreadFor, readWindowGeometry, sameDisplay, windowDisplay } from "../gaze/index.ts";
import { router } from "./api.ts";
import {
  DISCARD_MS,
  INITIAL_CALIBRATION_STATE,
  POINT_MS,
  calibrationStep,
  currentTarget,
  errorText,
  errorVerdict,
  missText,
  progressLabel,
  verifyDone,
  verifyError,
  verifyTargets,
  type CalibrationEvent,
  type CalibrationState,
  type Miss,
  type TimedPoint,
} from "./calibrationFlow.ts";
import { PLAY_ROUTE, errorText as messageOf } from "./common.tsx";
import { displayDetails, displayWarning } from "./displayDetails.ts";
import { dateLabel } from "./format.ts";
import { EYE_CHECK_MS, eyeCheck, type EyeCheckView } from "./eyeCheck.ts";
import { deviceTarget, distancePx, monitorSize } from "./gazeGeometry.ts";
import { gazeChipView, sourceTitle } from "./gazeView.ts";
import { GazeSourcePicker } from "./GazeSourcePicker.tsx";
import { readStage, sameStage, settleStage, type Stage } from "./settle.ts";
import { TrackerSetup } from "./TrackerSetup.tsx";
import { setCalibrating, useGaze } from "./useGaze.ts";

const TICK_MS = 50;

const reducer = (s: CalibrationState, e: CalibrationEvent) => calibrationStep(s, e);

/** a point of the stage's own coordinates in the viewport */
const inViewport = (stage: Stage) => (p: ViewportPoint) => ({ x: p.x + stage.left, y: p.y + stage.top });

const MOVED = "The window changed its size or display, so the dots were no longer in the right place. Start again.";

function isRecording(s: CalibrationState): boolean {
  return s.step === "device" || s.step === "point" || (s.step === "verify" && !verifyDone(s));
}

export function CalibrationScreen() {
  const { Link } = router();
  const gaze = useGaze();
  const [state, dispatch] = React.useReducer(reducer, INITIAL_CALIBRATION_STATE);
  const [useDevice, setUseDevice] = React.useState(true);
  const [saveNote, setSaveNote] = React.useState<string | undefined>(undefined);
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const buffer = React.useRef<TimedPoint[]>([]);
  const ownFullscreen = React.useRef(false);
  /** where the dots of the running measurement are drawn */
  const [stage, setStage] = React.useState<Stage | undefined>(undefined);
  /** waiting for the window to settle after Start */
  const [starting, setStarting] = React.useState(false);
  const mounted = React.useRef(true);
  /** the tracker's own calibration was started and is neither saved nor undone */
  const deviceOpen = React.useRef<DeviceCalibration | undefined>(undefined);
  const [deviceNote, setDeviceNote] = React.useState<string | undefined>(undefined);
  const recording = isRecording(state);
  const recordingRef = React.useRef(recording);
  recordingRef.current = recording;

  const status = gaze.status;
  const connected = status?.connection === "connected";
  const deviceCal = status?.kind === "tobii" ? gaze.source?.deviceCalibration : undefined;

  // measure on the display this window is on, not the saved calibration's
  React.useEffect(() => {
    setCalibrating(true);
    return () => setCalibrating(false);
  }, []);

  // uncalibrated viewport samples while a dot is shown; the reducer keeps those of the current point
  React.useEffect(() => {
    buffer.current = [];
    if (!recording) return;
    return gaze.subscribe((s) => {
      if (!s.raw) buffer.current.push({ t: s.t, x: 0, y: 0, lost: true });
      else buffer.current.push({ t: s.t, x: s.raw.x, y: s.raw.y });
    });
  }, [recording, gaze.subscribe]);

  React.useEffect(() => {
    if (!recording) return;
    const id = window.setInterval(() => {
      dispatch({ type: "tick", nowMs: performance.now(), nowIso: new Date().toISOString(), samples: buffer.current.splice(0) });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [recording]);

  // --- the tracker's own calibration (Tobii) ---
  const deviceStage = state.step === "device" ? `${state.stage}:${state.index}` : "";
  React.useEffect(() => {
    if (state.step !== "device") return;
    if (!deviceCal) {
      dispatch({ type: "deviceFailed", message: "the tracker is not connected" });
      return;
    }
    let cancelled = false;
    const fail = (err: unknown) => {
      if (!cancelled) dispatch({ type: "deviceFailed", message: messageOf(err) });
    };
    if (state.stage === "starting") {
      deviceOpen.current = deviceCal;
      deviceCal.start().then(() => {
        if (!cancelled) dispatch({ type: "deviceReady", nowMs: performance.now() });
      }, fail);
    } else if (state.stage === "point") {
      const index = state.index;
      const target = state.targets[index];
      // give the eyes the same head start as the page's own recording
      const timer = window.setTimeout(() => {
        const geo = readWindowGeometry();
        // read now: the last rendered status may be from before fullscreen
        const screen = gaze.source?.status().screen;
        const monitor = monitorSize(screen, window.screen, geo.devicePixelRatio);
        const norm = deviceTarget(target, geo, monitor, screen);
        deviceCal.addPoint(norm.x, norm.y).then((taken) => {
          if (!cancelled) dispatch({ type: "deviceAdded", index, rejected: !taken });
        }, fail);
      }, DISCARD_MS);
      return () => {
        cancelled = true;
        window.clearTimeout(timer);
      };
    } else {
      // in use from here on, but stored only by save()
      deviceCal.finish().then(() => {
        if (!cancelled) dispatch({ type: "deviceFinished", nowMs: performance.now() });
      }, fail);
    }
    return () => {
      cancelled = true;
    };
  }, [deviceStage]);

  // back to the tracker's previous calibration unless the new one was saved
  const undoDevice = React.useCallback(() => {
    const cal = deviceOpen.current;
    if (!cal) return;
    deviceOpen.current = undefined;
    const say = (text: string) => {
      if (mounted.current) setDeviceNote(text);
    };
    say("Going back to the tracker's previous calibration…");
    cal.rollback().then(
      (r) =>
        say(
          r === "restored"
            ? "The tracker's previous calibration is back in use."
            : r === "unknown"
              ? "The tracker had no earlier calibration to go back to. Unplug it for a moment to clear the unfinished one."
              : "",
        ),
      (err) => say(`The tracker's previous calibration couldn't be restored: ${messageOf(err)}. Unplug the tracker and connect it again.`),
    );
  }, []);
  React.useEffect(() => {
    if (state.step === "intro" || state.step === "failed") undoDevice();
  }, [state.step, undoDevice]);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      undoDevice();
    };
  }, [undoDevice]);

  // the dots stay where they were put: a window that changes under them voids the measurement
  React.useEffect(() => {
    if (!recording || !stage) return;
    const check = () => {
      const el = rootRef.current;
      if (el && !sameStage(readStage(el), stage)) dispatch({ type: "cancel", message: MOVED });
    };
    check();
    window.addEventListener("resize", check);
    const id = window.setInterval(check, 250); // moving to another display fires no resize
    return () => {
      window.removeEventListener("resize", check);
      window.clearInterval(id);
    };
  }, [recording, stage]);

  // --- fullscreen ---
  const exitOwnFullscreen = React.useCallback(() => {
    if (document.fullscreenElement && document.fullscreenElement === rootRef.current) {
      void document.exitFullscreen().catch(() => undefined);
    }
    ownFullscreen.current = false;
  }, []);

  React.useEffect(() => {
    const onChange = () => {
      if (document.fullscreenElement || !ownFullscreen.current) return;
      ownFullscreen.current = false;
      // the geometry changed under the dots: the measurement is void
      if (recordingRef.current) dispatch({ type: "cancel", message: "Fullscreen was left, so the calibration stopped." });
    };
    document.addEventListener("fullscreenchange", onChange);
    return () => document.removeEventListener("fullscreenchange", onChange);
  }, []);
  React.useEffect(() => exitOwnFullscreen, [exitOwnFullscreen]);
  React.useEffect(() => {
    if (state.step === "intro" || state.step === "saved" || state.step === "failed") exitOwnFullscreen();
  }, [state.step, exitOwnFullscreen]);

  // Esc stops a running measurement (in fullscreen the browser exits first, which stops it too)
  React.useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") dispatch({ type: "cancel", message: "Stopped." });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [recording]);

  // the tracker went away mid-measurement
  React.useEffect(() => {
    if (recordingRef.current && !connected) dispatch({ type: "cancel", message: "The eye tracker disconnected." });
  }, [connected]);

  const begin = async (withDevice = useDevice) => {
    const el = rootRef.current;
    // read now: the last rendered status may be older
    if (!el || starting || gaze.source?.status().displayUnset) return;
    setStarting(true);
    setSaveNote(undefined);
    setDeviceNote(undefined);
    if (!document.fullscreenElement && el.requestFullscreen) {
      try {
        await el.requestFullscreen();
        ownFullscreen.current = true;
      } catch {
        // no fullscreen (iframe, refused): calibrate the window as it is
      }
    }
    const fullscreen = document.fullscreenElement !== null;
    const settled = await settleStage(el);
    if (!mounted.current) return;
    setStarting(false);
    if (fullscreen && document.fullscreenElement === null) return; // left again meanwhile
    if (!settled) {
      exitOwnFullscreen();
      dispatch({ type: "cancel", message: "The window kept changing its size. Start again." });
      return;
    }
    setStage(settled);
    dispatch({
      type: "start",
      targets: calibrationPoints(settled.width, settled.height).map(inViewport(settled)),
      maxSpreadPx: maxSpreadFor(settled.width),
      nowMs: performance.now(),
      device: withDevice && deviceCal !== undefined,
    });
  };

  const verify = () => {
    if (!stage) return;
    dispatch({ type: "verify", targets: verifyTargets(stage.width, stage.height).map(inViewport(stage)), nowMs: performance.now() });
  };

  const save = (fitted: Calibration) => {
    const c: Calibration = { ...fitted, display: stage?.display };
    const stored = gaze.setCalibration(c);
    const cal = deviceOpen.current;
    deviceOpen.current = undefined;
    cal?.commit().then(
      (ok) => {
        if (!ok && mounted.current) setDeviceNote("The browser couldn't store the tracker's own calibration: calibrate again after unplugging it.");
      },
      (err) => {
        if (mounted.current) setDeviceNote(`The tracker's own calibration wasn't stored: ${messageOf(err)}`);
      },
    );
    setSaveNote(stored ? undefined : "The browser blocked storage: the calibration applies until the page is reloaded.");
    dispatch({ type: "saved", calibration: c });
  };
  const reset = () => {
    const stored = gaze.setCalibration(undefined);
    setSaveNote(stored ? undefined : "The browser blocked storage.");
    dispatch({ type: "saved", calibration: IDENTITY_CALIBRATION, device: false });
  };

  const target = currentTarget(state);
  const progress = progressLabel(state);
  const total = "targets" in state ? state.targets.length : 0;
  const done = "index" in state ? state.index : 0;

  return (
    <div className="skilltree-play stp-calib-page">
      <div
        ref={rootRef}
        className={`stp-calib${recording ? " is-recording" : ""}${status?.kind === "mouse" ? " is-mouse" : ""}`}
      >
        {target && (
          <div key={`${state.step}-${done}`} className="stp-calib-dot" style={{ left: target.x - (stage?.left ?? 0), top: target.y - (stage?.top ?? 0) }} aria-hidden="true">
            <span className="stp-calib-ring" style={{ animationDuration: `${POINT_MS}ms` }} />
            <span className="stp-calib-core" />
          </div>
        )}
        {starting && (
          <div className="stp-calib-wait" role="status">
            Waiting for fullscreen…
          </div>
        )}
        {state.step === "device" && state.stage !== "point" && (
          <div className="stp-calib-wait" role="status">
            <span className="spinner-border spinner-border-sm mr-2" aria-hidden="true" />
            {state.stage === "starting" ? "Preparing the tracker…" : "The tracker is storing its calibration…"}
          </div>
        )}
        {recording && progress && (
          <div className="stp-calib-progress" role="status">
            <span className="stp-small stp-mono">{progress}</span>
            <div className="stp-bar" aria-hidden="true">
              <div style={{ width: `${total > 0 ? (done / total) * 100 : 0}%` }} />
            </div>
            <span className="stp-small stp-muted">Look at the dot until it is gone · Esc stops</span>
          </div>
        )}

        {state.step === "fitted" && (
          <>
            <ResultPlot
              stage={stage}
              points={state.pairs.map((p) => ({ target: p.target, measured: applyCalibration(p.measured, state.calibration) }))}
            />
            <div className="stp-calib-card" role="dialog" aria-labelledby="stp-calib-title">
              <span className="stp-eyebrow">{state.device ? "Tracker calibrated · correction fitted" : "Calibration measured"}</span>
              <ErrorLine id="stp-calib-title" px={state.calibration.errorPx} label="Mean error" />
              <p className="stp-small stp-muted">
                {state.pairs.length} of {state.pairs.length + state.misses.length} points had a steady gaze. Rings are the targets,
                dots where your gaze landed after the correction.
              </p>
              <MissList misses={state.misses} />
              <div className="stp-overlay-actions">
                <button type="button" className="stp-btn stp-btn-orange" onClick={verify}>
                  Check on new points
                </button>
                <button type="button" className="stp-btn stp-btn-outline" onClick={() => save(state.calibration)}>
                  Save
                </button>
                <button type="button" className="stp-btn stp-btn-outline" onClick={() => dispatch({ type: "retry" })}>
                  Retry
                </button>
              </div>
            </div>
          </>
        )}

        {state.step === "verify" && verifyDone(state) && (
          <>
            <ResultPlot stage={stage} points={state.results} />
            <div className="stp-calib-card" role="dialog" aria-labelledby="stp-calib-title">
              <span className="stp-eyebrow">Check</span>
              <ErrorLine id="stp-calib-title" px={verifyError(state.results)} label="Error on new points" />
              <p className="stp-small stp-muted">
                Fitted on the calibration points: {errorText(state.calibration.errorPx)}.{" "}
                {state.results.filter((r) => r.measured).length} of {state.results.length} check points had a steady gaze.
              </p>
              <div className="stp-overlay-actions">
                <button type="button" className="stp-btn stp-btn-orange" onClick={() => save(state.calibration)}>
                  Save
                </button>
                <button type="button" className="stp-btn stp-btn-outline" onClick={verify}>
                  Check again
                </button>
                <button type="button" className="stp-btn stp-btn-outline" onClick={() => dispatch({ type: "retry" })}>
                  Retry
                </button>
              </div>
            </div>
          </>
        )}

        {!starting && (state.step === "intro" || state.step === "failed" || state.step === "saved") && (
          <div className="stp-calib-card" role="region" aria-labelledby="stp-calib-title">
            <div className="stp-calib-head">
              <h1 id="stp-calib-title" className="stp-h2">
                Gaze calibration
              </h1>
              <Link to={PLAY_ROUTE} className="stp-small stp-orange">
                Back to choices
              </Link>
            </div>

            {state.step === "intro" && (
              <>
                {state.message && (
                  <p className="stp-small stp-orange" role="alert">
                    {state.message}
                  </p>
                )}
                <p className="stp-soft stp-lh">
                  The screen goes fullscreen and shows nine dots, one after the other. Keep your head still and look at each
                  dot until it shrinks away.
                  {deviceCal ? " The tracker calibrates itself first, then the dots run once more to fit a correction." : ""}
                </p>
                <SourceLine />
                {deviceCal && (
                  <label className="stp-toggle stp-small">
                    <input type="checkbox" checked={useDevice} onChange={(e) => setUseDevice(e.currentTarget.checked)} />
                    Calibrate the tracker itself too (recommended after moving it)
                  </label>
                )}
                <CurrentCalibration calibration={gaze.calibration} />
                {deviceCal && <StoredDeviceCalibration cal={deviceCal} />}
                {deviceNote && (
                  <p className="stp-small stp-muted stp-lh" role="status">
                    {deviceNote}
                  </p>
                )}
                {status?.kind === "tobii" && connected && <DisplayDetails />}
                {status?.kind === "tobii" && connected && <EyeCheck />}
                {connected && status?.displayUnset && (
                  <p className="stp-small stp-orange stp-lh">
                    Start is locked until the display's size has been written to the tracker (the "Write this to the tracker" button).
                  </p>
                )}
                <div className="stp-overlay-actions stp-calib-actions">
                  <button type="button" className="stp-btn stp-btn-orange" disabled={!connected || status?.displayUnset} onClick={() => void begin()}>
                    Start
                  </button>
                  {gaze.calibrated && (
                    <button type="button" className="stp-btn stp-btn-outline" onClick={reset}>
                      Reset to no correction
                    </button>
                  )}
                </div>
              </>
            )}

            {state.step === "failed" && (
              <>
                <p className="stp-error" role="alert">
                  {state.message}
                </p>
                <MissList misses={state.misses ?? []} />
                {deviceNote && <p className="stp-small stp-muted stp-lh">{deviceNote}</p>}
                {state.device && deviceCal && connected && <EyeCheck />}
                {state.device && deviceCal && deviceCal.answers().length > 0 && (
                  <details className="stp-small stp-muted">
                    <summary>The tracker's answers (for a report)</summary>
                    <pre className="stp-mono stp-calib-details">{deviceCal.answers().join("\n")}</pre>
                  </details>
                )}
                <div className="stp-overlay-actions stp-calib-actions">
                  <button type="button" className="stp-btn stp-btn-orange" onClick={() => dispatch({ type: "retry" })}>
                    Retry
                  </button>
                  {state.device && (
                    <button
                      type="button"
                      className="stp-btn stp-btn-outline"
                      disabled={!connected || status?.displayUnset}
                      onClick={() => {
                        setUseDevice(false);
                        void begin(false);
                      }}
                    >
                      Calibrate without this step
                    </button>
                  )}
                </div>
              </>
            )}

            {state.step === "saved" && (
              <>
                <p className="stp-soft stp-lh" role="status">
                  {state.calibration.points > 0
                    ? `Saved. Gaze is corrected by this calibration (${errorText(state.calibration.errorPx)} mean error) from now on.`
                    : "The correction is reset: gaze is mapped by the window geometry alone."}
                </p>
                {saveNote && <p className="stp-small stp-orange">{saveNote}</p>}
                {deviceNote && <p className="stp-small stp-orange">{deviceNote}</p>}
                <div className="stp-overlay-actions stp-calib-actions">
                  <Link to={PLAY_ROUTE} className="stp-btn stp-btn-orange">
                    Back to choices
                  </Link>
                  <button type="button" className="stp-btn stp-btn-outline" onClick={() => dispatch({ type: "retry" })}>
                    Calibrate again
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function ErrorLine(props: { id: string; px: number | undefined; label: string }) {
  const verdict = errorVerdict(props.px);
  return (
    <div className="stp-col">
      <span id={props.id} className="stp-summary-title">
        {props.label}: <span className="stp-mono">{errorText(props.px)}</span>
      </span>
      <span className={`stp-small stp-tone-${verdict.tone}`}>{verdict.text}</span>
    </div>
  );
}

/** the source and its state, with a connect button when it isn't connected */
/** Live: how well the tracker sees each eye, to get into position before Start. */
function EyeCheck() {
  const source = useGaze().source;
  const [view, setView] = React.useState<EyeCheckView | undefined>(undefined);
  React.useEffect(() => {
    if (!source) return;
    let recent: GazeSample[] = [];
    const off = source.onSample((s) => recent.push(s));
    const id = window.setInterval(() => {
      const from = performance.now() - EYE_CHECK_MS;
      recent = recent.filter((s) => s.t >= from);
      setView(eyeCheck(recent));
    }, 250);
    return () => {
      off();
      window.clearInterval(id);
    };
  }, [source]);
  if (!view) return null;
  return (
    <div className="stp-col stp-gap-sm stp-small">
      <div className="stp-row">
        <span>{view.text}</span>
        <span className={view.good ? "stp-tone-blue" : "stp-tone-orange"}>{view.good ? "ready" : "not steady"}</span>
      </div>
      {view.advice && <p className="stp-orange stp-lh">{view.advice}</p>}
    </div>
  );
}

function SourceLine() {
  const gaze = useGaze();
  const status = gaze.status;
  const chip = gazeChipView(gaze.settings, status, gaze.calibrated);
  if (!status)
    return (
      <div className="stp-col stp-gap-sm">
        <GazeSourcePicker />
        <p className="stp-small stp-orange stp-lh">{chip.hint}</p>
      </div>
    );
  const connected = status.connection === "connected";
  return (
    <div className="stp-col stp-gap-sm">
      <GazeSourcePicker />
      <div className="stp-row">
        <span>{sourceTitle(status.kind, status.signal)}</span>
        <span className={`stp-tone-${chip.tone}`}>{connected ? "connected" : status.connection}</span>
      </div>
      {connected && status.message && <p className="stp-small stp-orange stp-lh">{status.message}</p>}
      {!connected && chip.hint && <p className="stp-small stp-muted stp-lh">{chip.hint}</p>}
      {chip.canConnect && (
        <button type="button" className="stp-btn stp-btn-outline stp-btn-sm stp-self-start" onClick={gaze.connect}>
          Connect eye tracker
        </button>
      )}
    </div>
  );
}

function CurrentCalibration(props: { calibration: Calibration }) {
  const c = props.calibration;
  if (c.points === 0) return <p className="stp-small stp-muted">No correction saved yet.</p>;
  const elsewhere = c.display !== undefined && !sameDisplay(c.display, windowDisplay());
  return (
    <p className="stp-small stp-muted">
      Saved correction: {c.points} points, {errorText(c.errorPx)} mean error
      {c.createdAt ? `, measured ${dateLabel(c.createdAt.slice(0, 10))}` : ""}.
      {elsewhere ? " It was measured on another display: calibrate again if the tracker is on this one now." : ""}
    </p>
  );
}

/** which points gave no fixation, and why */
function MissList(props: { misses: Miss[] }) {
  if (props.misses.length === 0) return null;
  return (
    <ul className="stp-small stp-muted stp-calib-misses">
      {props.misses.map((m) => (
        <li key={m.index}>
          Point {m.index + 1}: {missText(m)}
        </li>
      ))}
    </ul>
  );
}

/** the tracker's own calibration kept in this browser, with a way to drop it */
function StoredDeviceCalibration(props: { cal: DeviceCalibration }) {
  const [cleared, setCleared] = React.useState(false);
  if (cleared) {
    return (
      <p className="stp-small stp-muted stp-lh" role="status">
        Forgotten. The tracker itself keeps its calibration until it is unplugged.
      </p>
    );
  }
  if (!props.cal.stored()) return null;
  return (
    <div className="stp-col stp-gap-sm">
      <p className="stp-small stp-muted stp-lh">The tracker's own calibration is stored in this browser. It is used on every connect while the tracker has the same display setup.</p>
      <button
        type="button"
        className="stp-btn stp-btn-outline stp-btn-sm stp-self-start"
        onClick={() => {
          props.cal.clearStored();
          setCleared(true);
        }}
      >
        Forget the stored tracker calibration
      </button>
    </div>
  );
}

/** the display and the tracker's setup, as text to check or copy */
function DisplayDetails() {
  const gaze = useGaze();
  const [open, setOpen] = React.useState(false);
  const [point, setPoint] = React.useState<ViewportPoint | undefined>(undefined);
  const source = gaze.source;
  React.useEffect(() => {
    if (!open || !source) return;
    let last: ViewportPoint | undefined;
    const off = source.onSample((s) => {
      const screen = source.status().screen;
      last = s.valid && screen ? { x: s.x / screen.width, y: s.y / screen.height } : undefined;
    });
    const id = window.setInterval(() => setPoint(last), 250);
    return () => {
      off();
      window.clearInterval(id);
    };
  }, [open, source]);
  const display = windowDisplay();
  const warning = displayWarning(gaze.status, display);
  return (
    <>
      {warning && <p className="stp-small stp-orange stp-lh">{warning}</p>}
      <TrackerSetup />
      <details className="stp-small stp-muted" onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>Display details</summary>
        <p className="stp-lh">
          Look at the middle of this display: the gaze on the tracker's area should read about 0.5, 0.5. If it doesn't, the
          tracker is set up for another display.
        </p>
        <pre className="stp-small stp-calib-details">
          {displayDetails({
            geo: readWindowGeometry(),
            screen: window.screen,
            display,
            calibrated: gaze.calibration.display,
            status: gaze.status,
            gaze: point,
          })}
        </pre>
      </details>
    </>
  );
}

/** targets (rings) and where the gaze landed (dots), joined by a line */
function ResultPlot(props: { stage: Stage | undefined; points: { target: ViewportPoint; measured?: ViewportPoint; miss?: Miss }[] }) {
  if (!props.stage) return null;
  const { left, top, width: w, height: h } = props.stage;
  return (
    <svg className="stp-calib-plot" viewBox={`${left} ${top} ${w} ${h}`} width={w} height={h} aria-hidden="true">
      {props.points.map((p, i) => (
        <g key={i}>
          <circle className="stp-calib-target" cx={p.target.x} cy={p.target.y} r={14} />
          {p.measured ? (
            <>
              <line className="stp-calib-miss" x1={p.target.x} y1={p.target.y} x2={p.measured.x} y2={p.measured.y} />
              <circle className="stp-calib-measured" cx={p.measured.x} cy={p.measured.y} r={5} />
              <text className="stp-calib-label" x={p.target.x + 18} y={p.target.y - 18}>
                {Math.round(distancePx(p.measured, p.target))} px
              </text>
            </>
          ) : (
            <text className="stp-calib-label" x={p.target.x + 18} y={p.target.y - 18}>
              {p.miss ? missText(p.miss) : "no steady gaze"}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}
