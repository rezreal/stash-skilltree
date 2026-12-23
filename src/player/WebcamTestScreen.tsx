// /skilltree/webcam-test: what the webcam checks detect right now, outside a
// clip. The mirrored picture with the detected body and hand points, what the
// camera sees at all (face, body, hands, legs, feet, analysis rate), and every check the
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
import { freshBody, viewOf } from "../prompts/body3d.ts";
import {
  combineText,
  createWebcamTester,
  groupsNeedHands,
  isSlowRate,
  readingOk,
  readingText,
  WEBCAM_GROUPS,
  webcamActionsIn,
  webcamCountText,
  webcamGroupOf,
  webcamStateText,
  type WebcamBasis,
  type WebcamCheckRow,
  type WebcamGroup,
} from "../checks/webcamTest.ts";
import { ZONE_ACTIONS, zoneMarks } from "../checks/zoneMarks.ts";
import { VIEWER_RATE } from "../perception/viewer.ts";
import { POSE } from "../prompts/types.ts";
import type { Body3D, CombineState, NormPoint, ViewerFrame } from "../prompts/types.ts";
import { usePluginSettings } from "../ui/pluginApi.ts";
import { router } from "./api.ts";
import { PLAY_ROUTE, STROKE_CAMERA_ROUTE } from "./common.tsx";
import { loadCameras, loadStrokeCalibration, loadWideCamera, saveCameras, saveWideCamera, type CamerasChoice } from "./storage.ts";
import { useTicker } from "./useTrack.ts";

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
  /** the newest frame of each camera */
  const latest = React.useRef<[ViewerFrame?, ViewerFrame?]>([]);
  useTicker(on, 200);
  const [, redraw] = React.useState(0);
  const reset = () => {
    tester.reset();
    redraw((n) => n + 1);
  };

  const [wide, setWide] = React.useState(() => loadWideCamera());
  // which cameras, and the picture's shape, are asked for when they open
  const restart = () => {
    const m = cameraManager();
    m.stopNow();
    m.retry();
  };
  const chooseWide = (next: boolean) => {
    saveWideCamera(next);
    setWide(next);
    restart();
  };
  const [chosen, setChosen] = React.useState(() => loadCameras());
  const chooseCameras = (next: CamerasChoice) => {
    saveCameras(next);
    setChosen(next);
    restart();
  };
  const devices = useCameraDevices(on);

  // the rate of an action prompt while the page is open; idle after
  React.useEffect(() => {
    if (!on) return;
    viewer.setRate(VIEWER_RATE.action);
    const off = viewer.subscribe((f) => {
      latest.current[f.camera ?? 0] = f;
      tester.push(f);
    });
    return () => {
      off();
      latest.current = [];
      viewer.setRate(VIEWER_RATE.idle);
    };
  }, [on, viewer, tester]);

  React.useEffect(() => {
    if (!on || !hands) return;
    viewer.setHands(true);
    return () => viewer.setHands(false);
  }, [on, viewer, hands]);

  const now = performance.now();
  const cameras = on ? viewer.cameras() : [];
  const two = cameras.filter((c) => c.stream).length === 2;
  const basis = tester.basis(now);
  const newest = two ? latest.current.reduce((a, f) => (f && (!a || f.t > a.t) ? f : a), undefined as ViewerFrame | undefined) : undefined;
  const combining = two && chosen.combine !== false;
  // of the shown groups, in the list's order, so a badge keeps its place among the others
  const detected = (on ? groups.flatMap(webcamActionsIn) : [])
    .map((a) => tester.row(a, now))
    .filter((r) => r.state === "detected");
  const zoneRows = on ? ZONE_ACTIONS.filter((a) => groups.includes(webcamGroupOf(a))).map((a) => tester.row(a, now)) : [];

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
          <>
          <div className="stp-camtest-setup">
            <CameraChoices chosen={chosen} devices={devices} problems={cameras.map((c) => c.problem?.message)} onChange={chooseCameras} />
            <label className="stp-toggle stp-small" title="Shows more to the sides with most cameras, but less above and below with some">
              <input type="checkbox" checked={wide} onChange={(e) => chooseWide(e.currentTarget.checked)} />
              Wide picture
            </label>
            {chosen.second.on && (
              <label className="stp-toggle stp-small" title="Works out where your body is in space from both cameras. Off: each check goes by one camera">
                <input
                  type="checkbox"
                  checked={chosen.combine !== false}
                  onChange={(e) => {
                    const { combine: _, ...rest } = chosen;
                    chooseCameras(e.currentTarget.checked ? rest : { ...rest, combine: false });
                  }}
                />
                3D pose from both cameras
              </label>
            )}
          </div>
          <div className="stp-camtest">
            <div className="stp-camtest-side">
              <div className="stp-camtest-views">
                {two ? (
                  cameras.map((c, i) => <Picture key={i} stream={c.stream} frame={latest.current[i]} label={`Camera ${i + 1}`} zones={zoneRows} caption />)
                ) : (
                  <Picture stream={cameras.find((c) => c.stream)?.stream} frame={latest.current[0]} label="Your camera" zones={zoneRows} />
                )}
              </div>
              {zoneRows.length > 0 && (
                <p className="stp-small stp-muted">The dashed outlines are where a slap, a kiss or a hand on the throat is looked for. They light up when it is seen.</p>
              )}
              {combining && <Pose3D body={newest && freshBody(newest)} state={newest?.combine} />}
              <div className="stp-camtest-info">
                {on ? <Basis basis={basis} two={two} /> : <p className="stp-muted">Starting the camera… allow it if the browser asks.</p>}
                <div className="stp-row-gap">
                  <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={() => setCamOn(false)}>
                    Stop
                  </button>
                  <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={reset}>
                    Reset counts
                  </button>
                </div>
                {on && basis.dark && (
                  <p className="stp-small stp-orange" role="status">
                    The picture is too dark, so points may jump. Turn on a light in front of you.
                  </p>
                )}
              </div>
              {detected.length === 0 ? (
                <p className="stp-camtest-now stp-muted">Nothing detected</p>
              ) : (
                <ul className="stp-camtest-now" aria-label="Detected now">
                  {detected.map((r) => (
                    <li key={r.action}>
                      {r.label}
                      {r.strokesPerMin !== undefined && ` · ${r.strokesPerMin}/min`}
                    </li>
                  ))}
                </ul>
              )}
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
                  {two ? " Two cameras take twice the work: switch one off if you don't need both." : ""}
                  {hands ? " Pick a group without strokes and hands: finding single fingers takes the most time." : ""}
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
          </>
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

/** one camera's mirrored picture with the points found in it */
function Picture(props: { stream: MediaStream | undefined; frame: ViewerFrame | undefined; label: string; zones: readonly WebcamCheckRow[]; caption?: boolean }) {
  const { stream, frame } = props;
  const videoRef = React.useRef<HTMLVideoElement | null>(null);
  React.useEffect(() => {
    const el = videoRef.current;
    if (!el || !stream) return;
    el.srcObject = stream;
    void el.play().catch(() => undefined);
    return () => {
      el.srcObject = null;
    };
  }, [stream]);
  return (
    <div>
      <div className="stp-stroke-view stp-camtest-view" style={{ aspectRatio: String(frame?.aspect ?? 4 / 3) }}>
        <video ref={videoRef} muted playsInline autoPlay aria-label={props.label} />
        <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
          {frame &&
            zoneMarks(frame, props.zones).map((z) => (
              <polygon key={z.id} className={`stp-camtest-zone${z.lit ? " is-lit" : ""}`} points={z.points.map((p) => `${p.x},${p.y}`).join(" ")} />
            ))}
          {frame?.pose && <Points points={frame.pose} aspect={frame.aspect} minVisibility={0.5} />}
          {frame?.hands?.map((h, i) => <Points key={i} points={h} aspect={frame.aspect} hand />)}
        </svg>
      </div>
      {props.caption && <span className="stp-small stp-muted">{props.label}</span>}
    </div>
  );
}

const BONES: readonly (readonly [number, number])[] = [
  [POSE.leftShoulder, POSE.rightShoulder],
  [POSE.leftHip, POSE.rightHip],
  ...([
    [POSE.leftShoulder, POSE.leftElbow, POSE.leftWrist, POSE.leftIndex],
    [POSE.rightShoulder, POSE.rightElbow, POSE.rightWrist, POSE.rightIndex],
    [POSE.leftShoulder, POSE.leftHip, POSE.leftKnee, POSE.leftAnkle],
    [POSE.rightShoulder, POSE.rightHip, POSE.rightKnee, POSE.rightAnkle],
  ] as const).flatMap((c) => c.slice(1).map((p, i) => [c[i]!, p] as const)),
];

/** the body combined from both cameras, from its front (mirrored, like the pictures) and from its side */
function Pose3D(props: { body: Body3D | undefined; state: CombineState | undefined }) {
  const { body } = props;
  const s = combineText(props.state);
  return (
    <div className="stp-camtest-3d">
      <div className="stp-row">
        <span className="stp-muted">3D pose</span>
        <span className={s.ok ? "stp-blue" : "stp-orange"}>{s.text}</span>
      </div>
      {body && s.ok ? (
        <div className="stp-camtest-figures">
          <Figure points={viewOf(body, "front")} label="From the front" mirrored />
          <Figure points={viewOf(body, "side")} label="From the side" />
        </div>
      ) : (
        s.hint && <p className="stp-small stp-orange">{s.hint}</p>
      )}
    </div>
  );
}

function Figure(props: { points: NormPoint[] | undefined; label: string; mirrored?: boolean }) {
  const p = props.points;
  if (!p) return null;
  const seen = (i: number) => (p[i]?.visibility ?? 1) >= 0.5;
  // the hips stay in the middle: the figure stands still while the person does
  const hips = { x: (p[POSE.leftHip]!.x + p[POSE.rightHip]!.x) / 2, y: (p[POSE.leftHip]!.y + p[POSE.rightHip]!.y) / 2 };
  const x = (i: number) => (props.mirrored ? -1 : 1) * (p[i]!.x - hips.x);
  const y = (i: number) => p[i]!.y - hips.y;
  return (
    <figure>
      <svg viewBox="-0.9 -1 1.8 2" role="img" aria-label={`Your 3D pose. ${props.label}`}>
        {BONES.filter(([a, b]) => seen(a) && seen(b)).map(([a, b]) => (
          <line key={`${a}-${b}`} x1={x(a)} y1={y(a)} x2={x(b)} y2={y(b)} />
        ))}
        {seen(POSE.nose) && <circle cx={x(POSE.nose)} cy={y(POSE.nose)} r={0.09} />}
        {[POSE.leftWrist, POSE.rightWrist].filter(seen).map((i) => (
          <circle key={i} className="is-hand" cx={x(i)} cy={y(i)} r={0.045} />
        ))}
      </svg>
      <figcaption className="stp-small stp-muted">{props.label}</figcaption>
    </figure>
  );
}

/** the browser's cameras; their names need the permission, so only while one runs */
function useCameraDevices(on: boolean): { id: string; label: string }[] {
  const [devices, setDevices] = React.useState<{ id: string; label: string }[]>([]);
  React.useEffect(() => {
    const md = navigator.mediaDevices;
    if (!on || !md?.enumerateDevices) return;
    let live = true;
    const read = () =>
      void md.enumerateDevices().then(
        (all) => {
          if (!live) return;
          const cams = all.filter((d) => d.kind === "videoinput" && d.deviceId);
          setDevices(cams.map((d, i) => ({ id: d.deviceId, label: d.label || `Camera ${i + 1}` })));
        },
        () => undefined,
      );
    read();
    md.addEventListener?.("devicechange", read);
    return () => {
      live = false;
      md.removeEventListener?.("devicechange", read);
    };
  }, [on]);
  return devices;
}

/** both cameras with a switch each; one always stays on */
function CameraChoices(props: {
  chosen: CamerasChoice;
  devices: { id: string; label: string }[];
  problems: (string | undefined)[];
  onChange: (next: CamerasChoice) => void;
}) {
  const { chosen, devices } = props;
  const firstId = chosen.first.id ?? devices[0]?.id;
  const secondId = chosen.second.id ?? devices.find((d) => d.id !== firstId)?.id;
  const row = (which: "first" | "second", name: string, id: string | undefined, problem: string | undefined) => {
    const c = chosen[which];
    const other = chosen[which === "first" ? "second" : "first"];
    const set = (next: { on: boolean; id: string | undefined }) =>
      props.onChange({ ...chosen, [which]: { on: next.on, ...(next.id ? { id: next.id } : {}) } });
    return (
      <div className="stp-camtest-camera">
        <label className="stp-toggle stp-small">
          <input type="checkbox" checked={c.on} disabled={c.on ? !other.on : !id} onChange={(e) => set({ on: e.currentTarget.checked, id })} />
          {name}
        </label>
        {devices.length > 1 && (
          <select aria-label={name} value={id ?? ""} onChange={(e) => set({ on: c.on, id: e.currentTarget.value })}>
            {devices.map((d) => (
              <option key={d.id} value={d.id}>
                {d.label}
              </option>
            ))}
          </select>
        )}
        {c.on && problem && (
          <span className="stp-small stp-orange" role="alert">
            {problem}
          </span>
        )}
      </div>
    );
  };
  return (
    <div className="stp-camtest-cameras">
      {row("first", "Camera 1, facing you", firstId, props.problems[0])}
      {row("second", "Camera 2, from another side", secondId, props.problems[1])}
      {devices.length === 1 && <span className="stp-small stp-muted">Connect another camera to use two.</span>}
    </div>
  );
}

function Basis(props: { basis: WebcamBasis; two: boolean }) {
  const { basis: b } = props;
  const found = (label: string, ok: boolean, text = ok ? "found" : "not found") => (
    <div className="stp-row">
      <span className="stp-muted">{label}</span>
      <span className={ok ? "stp-blue" : "stp-orange"}>{text}</span>
    </div>
  );
  const pair = (label: string, n: number) => found(label, n > 0, n > 0 ? `${n} found` : "not found");
  const present = b.presence.present;
  return (
    <div className="stp-camtest-basis">
      {found("You", present, present ? "in view" : b.presence.reason === "no-frames" ? "no pictures yet" : "not in view")}
      {found("Face", b.face)}
      {found("Body", b.body)}
      {pair("Hands", b.hands)}
      {pair("Legs", b.legs)}
      {pair("Feet", b.feet)}
      <div className="stp-row">
        <span className="stp-muted">Analysis</span>
        <span className="stp-mono">{props.two ? b.rates.map(rateText).join(" + ") : rateText(b.rate)} / s</span>
      </div>
    </div>
  );
}

const rateText = (rate: number | undefined): string => (rate === undefined ? "–" : rate.toFixed(1));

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
        {live && row.strokesPerMin !== undefined && <span className="stp-small stp-blue">about {row.strokesPerMin} strokes per minute</span>}
        {live && row.hint && <span className="stp-small stp-orange">{row.hint}</span>}
      </div>
      <div className="stp-camtest-result">
        <span className="stp-camtest-state">{live ? webcamStateText(row) : "–"}</span>
        {live && row.camera !== undefined && <span className="stp-small stp-muted">{row.combined ? "3D pose" : `Camera ${row.camera + 1}`}</span>}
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
