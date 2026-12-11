// The stroke calibration for WebXR hand tracking, on the stroke-camera page.
// The page can't be seen inside the headset, so this arms the recording:
// "Calibrate in VR", then enter VR with stash-webxr (hand tracking on,
// controllers down). As soon as hands are tracked a voice counts down, says
// "Stroke now" (5 s) and "Rest" (3 s), and the result is saved in this
// browser right away (or the problem spoken and shown here after leaving VR).
import { useXRViewer } from "../checks/useXRViewer.ts";
import type { StrokeCalibration } from "../prompts/stroke.ts";
import { createXRStrokeRecorder, type XRRecorderPhase, type XRRecorderResult } from "../prompts/xrStrokeRecorder.ts";
import { loadXRStrokeCalibration, saveXRStrokeCalibration } from "./storage.ts";

const SAY: Partial<Record<XRRecorderPhase, string>> = {
  countdown: "Hands found. Get ready to stroke in three seconds.",
  stroke: "Stroke now.",
  rest: "Rest. Keep your hand still.",
};

function say(text: string): void {
  try {
    const synth = globalThis.speechSynthesis;
    if (!synth) return;
    synth.cancel();
    synth.speak(new SpeechSynthesisUtterance(text));
  } catch {
    // no voice
  }
}

function describe(cal: StrokeCalibration): string {
  const when = cal.savedAt ? new Date(cal.savedAt).toLocaleDateString() : "";
  return `${cal.hand === "left" ? "Left" : "Right"} hand · ${Math.round(cal.rateHz * 60)} strokes per minute${when ? ` · saved ${when}` : ""}`;
}

export function XRStrokeCalibration() {
  const [saved, setSaved] = React.useState<StrokeCalibration | undefined>(() => loadXRStrokeCalibration());
  const [armed, setArmed] = React.useState(false);
  const [phase, setPhase] = React.useState<XRRecorderPhase>("waiting");
  const [result, setResult] = React.useState<XRRecorderResult | undefined>(undefined);
  const xr = useXRViewer({ enabled: armed });

  const subscribe = xr.subscribe;
  React.useEffect(() => {
    if (!armed) return;
    const rec = createXRStrokeRecorder(() => new Date().toISOString());
    let last: XRRecorderPhase = rec.phase;
    return subscribe((f) => {
      const p = rec.push(f);
      if (p === last) return;
      last = p;
      setPhase(p);
      const words = SAY[p];
      if (words) say(words);
      if (p === "done" && rec.result) {
        const r = rec.result;
        setResult(r);
        setArmed(false);
        if (r.ok) {
          saveXRStrokeCalibration(r.calibration);
          setSaved(r.calibration);
          say(`Done. Saved: ${Math.round(r.calibration.rateHz * 60)} strokes per minute.`);
        } else say(`That didn't work. ${r.problem}`);
      }
    });
  }, [armed, subscribe]);

  const start = () => {
    setResult(undefined);
    setPhase("waiting");
    setArmed(true);
  };

  return (
    <div className="stp-col stp-gap-sm">
      <h2 className="stp-caps">VR hand tracking</h2>
      <p className="stp-lh stp-soft">
        In a VR headset the webcam can't see you: while stash-webxr's VR session tracks your hands, stroking and hand
        prompts are checked from hand tracking. Its calibration is separate from the camera's.
      </p>
      <p className="stp-small">
        {saved ? (
          <>
            <span className="stp-blue">Calibrated:</span> {describe(saved)}{" "}
            <button
              type="button"
              className="stp-link-btn"
              onClick={() => {
                saveXRStrokeCalibration(undefined);
                setSaved(undefined);
              }}
            >
              Remove
            </button>
          </>
        ) : (
          <span className="stp-muted">Not calibrated: both hands are watched with default sizes.</span>
        )}
      </p>
      {result && !result.ok && <p className="stp-orange">{result.problem}</p>}
      {armed ? (
        <>
          <p className="stp-lh" role="status">
            {phase === "waiting"
              ? xr.state === "hands"
                ? "Hold your hands in view of the headset…"
                : "Now enter VR (hand tracking on, controllers down). A voice guides you: stroke when it says so, rest when it says so."
              : phase === "countdown"
                ? "Get ready…"
                : phase === "stroke"
                  ? "Stroke now"
                  : "Rest"}
          </p>
          <div className="stp-row-gap">
            <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={() => setArmed(false)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <div className="stp-row-gap">
          <button type="button" className="stp-btn stp-btn-orange stp-btn-sm" onClick={start}>
            {saved ? "Calibrate again in VR" : "Calibrate in VR"}
          </button>
        </div>
      )}
    </div>
  );
}
