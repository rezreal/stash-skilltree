// /skilltree/webcam-test: what the webcam checks detect right now, outside a
// clip. The mirrored picture with the detected body and hand points, what the
// camera sees at all (face, body, hands, analysis rate), and every check the
// webcam supports with its live result, measured values and count
// (src/checks/webcamTest.ts, which runs the session's own checkers).
//
// The camera is the shared one (useViewerPresence): it starts on the
// viewer's click, runs at the rate of an action prompt, and stops with Stop
// or when the page is left. Nothing is recorded, stored or sent. The hand
// model runs only while a group that needs it is shown, since it slows the
// analysis down.
import { cameraErrorHelp } from "../checks/gate.ts";
import { checksSettings } from "../checks/settings.ts";
import { cameraManager, useViewerPresence } from "../checks/useViewerPresence.ts";
import {
  createWebcamTester,
  groupsNeedHands,
  isSlowRate,
  readingOk,
  readingText,
  WEBCAM_GROUPS,
  webcamActionsIn,
  webcamCountText,
  webcamStateText,
  type WebcamBasis,
  type WebcamCheckRow,
  type WebcamGroup,
} from "../checks/webcamTest.ts";
import { VIEWER_RATE } from "../perception/viewer.ts";
import type { NormPoint, ViewerFrame } from "../prompts/types.ts";
import { usePluginSettings } from "../ui/pluginApi.ts";
import { router } from "./api.ts";
import { PLAY_ROUTE, STROKE_CAMERA_ROUTE } from "./common.tsx";
import { loadStrokeCalibration, loadWideCamera, saveWideCamera } from "./storage.ts";
import { useTicker } from "./useTrack.ts";

/** detections named in large type under the picture */
const NOW_MAX = 3;

const ALL_GROUPS = WEBCAM_GROUPS.map((g) => g.id);

export function WebcamTestScreen() {
  const { Link } = router();
  const promptsEnabled = checksSettings(usePluginSettings()).promptsEnabled;
  const [camOn, setCamOn] = React.useState(false);
  const viewer = useViewerPresence({ enabled: camOn });
  const on = camOn && viewer.state === "on";
  const [group, setGroup] = React.useState<WebcamGroup | undefined>(undefined);
  const groups = group ? [group] : ALL_GROUPS;
  const hands = groupsNeedHands(groups);
  const [stroke] = React.useState(() => loadStrokeCalibration());
  const [tester] = React.useState(() => createWebcamTester(stroke ? { stroke } : {}));
  const latest = React.useRef<ViewerFrame | undefined>(undefined);
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  useTicker(on, 200);
  const [, redraw] = React.useState(0);
  const reset = () => {
    tester.reset();
    redraw((n) => n + 1);
  };

  const [wide, setWide] = React.useState(() => loadWideCamera());
  const chooseWide = (next: boolean) => {
    saveWideCamera(next);
    setWide(next);
    // the picture's shape is asked for when the camera opens
    const m = cameraManager();
    m.stopNow();
    m.retry();
  };

  // the rate of an action prompt while the page is open; idle after
  React.useEffect(() => {
    if (!on) return;
    viewer.setRate(VIEWER_RATE.action);
    const off = viewer.subscribe((f) => {
      latest.current = f;
      tester.push(f);
    });
    return () => {
      off();
      latest.current = undefined;
      viewer.setRate(VIEWER_RATE.idle);
    };
  }, [on, viewer, tester]);

  React.useEffect(() => {
    if (!on || !hands) return;
    viewer.setHands(true);
    return () => viewer.setHands(false);
  }, [on, viewer, hands]);

  React.useEffect(() => {
    const el = videoRef.current;
    const stream = on ? viewer.stream() : null;
    if (!el || !stream) return;
    el.srcObject = stream;
    void el.play().catch(() => undefined);
    return () => {
      el.srcObject = null;
    };
  }, [on, viewer]);

  const now = performance.now();
  const frame = latest.current;
  const basis = tester.basis(now);
  // of the shown groups, the newest first: eyes open or hands off are detected most of the time
  const detected = (on ? groups.flatMap(webcamActionsIn) : [])
    .map((a) => tester.row(a, now))
    .filter((r) => r.state === "detected")
    .sort((a, b) => (b.lastAt ?? 0) - (a.lastAt ?? 0));

  return (
    <div className="skilltree-play">
      <div className="stp-sensor-page">
        <div className="stp-calib-head">
          <h1 className="stp-h1">Webcam test</h1>
          <Link to={PLAY_ROUTE} className="stp-small stp-orange">
            Back to choices
          </Link>
        </div>
        <p className="stp-soft stp-lh">
          See what the camera detects while you try the actions clips ask for. The checks are the ones a clip uses. The
          pictures are analysed in this browser: nothing is recorded, saved or sent.
        </p>
        {!promptsEnabled && (
          <p className="stp-small stp-orange">Prompt checks are off in the Skilltree plugin settings, so clips don't check these actions.</p>
        )}

        {!camOn || viewer.state === "off" ? (
          <div>
            <button type="button" className="stp-btn stp-btn-orange" onClick={() => setCamOn(true)}>
              Turn on the camera
            </button>
          </div>
        ) : viewer.state === "error" ? (
          <div className="stp-col" role="alert">
            <p className="stp-orange">{viewer.error?.message ?? "The camera didn't start."}</p>
            <div className="stp-row-gap">
              {cameraErrorHelp(viewer.error?.code).retry && (
                <button type="button" className="stp-btn stp-btn-orange stp-btn-sm" onClick={viewer.retry}>
                  Try again
                </button>
              )}
              <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={() => setCamOn(false)}>
                Close
              </button>
            </div>
          </div>
        ) : (
          <div className="stp-camtest">
            <div className="stp-camtest-side">
              <div className="stp-stroke-view stp-camtest-view" style={{ aspectRatio: String(frame?.aspect ?? 4 / 3) }}>
                <video ref={videoRef} muted playsInline autoPlay aria-label="Your camera" />
                <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
                  {frame?.pose && <Points points={frame.pose} aspect={frame.aspect} minVisibility={0.5} />}
                  {frame?.hands?.map((h, i) => <Points key={i} points={h} aspect={frame.aspect} hand />)}
                </svg>
              </div>
              <div className="stp-camtest-info">
                {on ? <Basis basis={basis} /> : <p className="stp-muted">Starting the camera… allow it if the browser asks.</p>}
                <div className="stp-row-gap">
                  <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={() => setCamOn(false)}>
                    Stop
                  </button>
                  <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={reset}>
                    Reset counts
                  </button>
                </div>
                <label className="stp-toggle stp-small" title="Shows more to the sides with most cameras, but less above and below with some">
                  <input type="checkbox" checked={wide} onChange={(e) => chooseWide(e.currentTarget.checked)} />
                  Wide picture
                </label>
                {on && basis.dark && (
                  <p className="stp-small stp-orange" role="status">
                    The picture is too dark, so points may jump. Turn on a light in front of you.
                  </p>
                )}
              </div>
              <p className="stp-camtest-now">
                {detected.length === 0 && <span className="stp-muted">Nothing detected</span>}
                {detected.slice(0, NOW_MAX).map((r) => (
                  <span key={r.action}>{r.label}</span>
                ))}
                {detected.length > NOW_MAX && <span className="stp-small stp-muted">and {detected.length - NOW_MAX} more</span>}
              </p>
            </div>

            <div className="stp-camtest-list">
              <div className="stp-row-gap" role="group" aria-label="Checks to show">
                <GroupButton label="All" on={group === undefined} onClick={() => setGroup(undefined)} />
                {WEBCAM_GROUPS.map((g) => (
                  <GroupButton key={g.id} label={g.label} on={group === g.id} onClick={() => setGroup(g.id)} />
                ))}
              </div>
              {on && isSlowRate(basis.rate, VIEWER_RATE.action) && (
                <p className="stp-small stp-orange">
                  The analysis is slow, so quick movements may be missed.
                  {hands ? " Pick a group other than Hands: finding single fingers takes the most time." : ""}
                </p>
              )}
              {WEBCAM_GROUPS.filter((g) => groups.includes(g.id)).map((g) => (
                <section key={g.id} aria-label={g.label}>
                  <h2 className="stp-caps">{g.label}</h2>
                  {g.id === "stroke" && (
                    <p className="stp-small stp-muted">
                      {stroke ? "Stroke camera calibrated. " : "Stroke camera not calibrated: both hands are watched with default sizes. "}
                      <Link to={STROKE_CAMERA_ROUTE} className="stp-orange">
                        {stroke ? "Recalibrate" : "Calibrate"}
                      </Link>
                    </p>
                  )}
                  <ul className="stp-camtest-rows">
                    {webcamActionsIn(g.id).map((a) => (
                      <CheckRow key={a} row={tester.row(a, now)} live={on} now={now} />
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function GroupButton(props: { label: string; on: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`stp-btn stp-btn-outline stp-btn-sm stp-camtest-group${props.on ? " is-on" : ""}`} aria-pressed={props.on} onClick={props.onClick}>
      {props.label}
    </button>
  );
}

function Basis(props: { basis: WebcamBasis }) {
  const { basis: b } = props;
  const found = (label: string, ok: boolean, text = ok ? "found" : "not found") => (
    <div className="stp-row">
      <span className="stp-muted">{label}</span>
      <span className={ok ? "stp-blue" : "stp-orange"}>{text}</span>
    </div>
  );
  const present = b.presence.present;
  return (
    <div className="stp-camtest-basis">
      {found("You", present, present ? "in view" : b.presence.reason === "no-frames" ? "no pictures yet" : "not in view")}
      {found("Face", b.face)}
      {found("Body", b.body)}
      {found("Hands", b.hands > 0, b.hands > 0 ? `${b.hands} found` : "not found")}
      <div className="stp-row">
        <span className="stp-muted">Analysis</span>
        <span className="stp-mono">{b.rate === undefined ? "–" : `${b.rate.toFixed(1)} / s`}</span>
      </div>
    </div>
  );
}

function CheckRow(props: { row: WebcamCheckRow; live: boolean; now: number }) {
  const { row, live } = props;
  const count = webcamCountText(row, props.now);
  return (
    <li className={`stp-camtest-row${live ? ` is-${row.state}` : ""}`}>
      <div className="stp-camtest-body">
        <span className="stp-camtest-label">{row.label}</span>
        {live &&
          row.readings.map((r) => {
            const t = readingText(r);
            return (
              <span key={r.label} className="stp-small">
                <span className={readingOk(r) ? "stp-blue" : "stp-soft"}>{t.value}</span> <span className="stp-muted">· {t.need}</span>
              </span>
            );
          })}
        {live && row.hint && <span className="stp-small stp-orange">{row.hint}</span>}
      </div>
      <div className="stp-camtest-result">
        <span className="stp-camtest-state">{live ? webcamStateText(row) : "–"}</span>
        {count && <span className="stp-small stp-muted">{count}</span>}
      </div>
    </li>
  );
}

/** detected points (normalized frame coordinates), round on a stretched viewBox */
function Points(props: { points: readonly NormPoint[]; aspect?: number | undefined; minVisibility?: number; hand?: boolean }) {
  const r = props.hand ? 0.005 : 0.008;
  return (
    <>
      {props.points.map((p, i) =>
        p.visibility === undefined || p.visibility >= (props.minVisibility ?? 0) ? (
          <ellipse key={i} cx={p.x} cy={p.y} rx={r} ry={r * (props.aspect ?? 4 / 3)} className={`stp-stroke-dot${props.hand ? " is-wrist" : ""}`} />
        ) : null,
      )}
    </>
  );
}
