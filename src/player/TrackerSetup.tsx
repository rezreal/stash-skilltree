// The tracker's display area on the calibration screen: what it holds, a
// form to write another one, and a button for the one saved for this display.
// It changes the tracker's own setup, so nothing here is written without a
// click on a button that shows the old and the new values. (On connect the
// source gives a tracker that lost its area the saved one back.)
import type { DisplayCorners } from "../gaze/types.ts";
import { loadArea, sameArea, saveArea, windowDisplay } from "../gaze/index.ts";
import { errorText as messageOf } from "./common.tsx";
import { cornersText, initialFields, readSetup, sizeText, withDiagonal, withLinedUp, writeFailure, type SetupFields } from "./displaySetup.ts";
import { MarkAlign } from "./MarkAlign.tsx";
import { browserStorage } from "./storage.ts";
import { useGaze } from "./useGaze.ts";

export function TrackerSetup() {
  const { status, source } = useGaze();
  const display = windowDisplay();
  const held = status?.displayArea;
  const [fields, setFields] = React.useState<SetupFields>(() => initialFields(held, display));
  const [aligning, setAligning] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [note, setNote] = React.useState<{ text: string; ok: boolean; raw?: string } | undefined>(undefined);
  if (!source?.setDisplayArea) return null;

  const saved = loadArea(display, browserStorage());
  const entered = readSetup(fields, display);
  const now = held ? `${sizeText(held)}${status?.displayUnset ? " (not set up)" : ""}` : "not reported";

  const write = async (corners: DisplayCorners) => {
    setBusy(true);
    setNote(undefined);
    try {
      const got = await source.setDisplayArea!(corners);
      const kept = saveArea(display, got, browserStorage());
      setNote({
        ok: true,
        text:
          `The tracker now holds ${sizeText(got)} (before: ${now}). Calibrate next.` +
          (kept ? "" : " The browser blocked storage, so these values aren't remembered."),
      });
    } catch (err) {
      const after = source.status();
      setNote({
        ok: false,
        text:
          "The tracker didn't take the display setup, so it can't be calibrated yet. Unplug it, plug it in again and retry once. " +
          "If it fails again, please report these lines:",
        raw: writeFailure({ reason: messageOf(err), tracker: after.device, sent: corners, before: held, held: after.displayArea }),
      });
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof SetupFields, label: string) => (
    <label className="stp-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={fields[key]}
        onChange={(e) => {
          const v = e.currentTarget.value;
          setFields((f) => (key === "diagonalIn" ? withDiagonal(f, v, display) : { ...f, [key]: v }));
        }}
      />
    </label>
  );

  return (
    <div className="stp-col stp-gap-sm">
      {saved && !(held && sameArea(held, saved)) && (
        <>
          <p className="stp-small stp-lh">
            Saved for this display: {sizeText(saved)}. The tracker holds: {now}.
          </p>
          <button type="button" className="stp-btn stp-btn-orange stp-btn-sm stp-self-start" disabled={busy} onClick={() => void write(saved)}>
            Write the saved setup to the tracker
          </button>
        </>
      )}
      <details className="stp-small" open={status?.displayUnset && !saved ? true : undefined}>
        <summary>Set the tracker up for this display</summary>
        <div className="stp-col stp-gap-sm">
          <button
            type="button"
            className="stp-btn stp-btn-orange stp-btn-sm stp-self-start"
            disabled={busy}
            onClick={() => {
              setNote(undefined);
              setAligning(true);
            }}
          >
            Line up with the marks on the tracker
          </button>
          <p className="stp-muted stp-lh">
            This fills in the size and the position below; nothing is written yet. Or enter them yourself: measure the lit picture with a ruler, without the frame, to the nearest mm. Or enter the diagonal the display is
            sold with and both are filled in.
          </p>
          <div className="stp-form-grid">
            {field("widthMm", "Picture width, mm")}
            {field("heightMm", "Picture height, mm")}
            {field("diagonalIn", "or diagonal, inches")}
          </div>
          <p className="stp-muted stp-lh">
            The tracker is taken to sit centred at the picture's lower edge, facing you. If yours sits elsewhere, adjust this. A
            few mm don't matter: the calibration evens them out.
          </p>
          <div className="stp-form-grid">
            {field("gapMm", "Picture starts this far above the tracker, mm")}
            {field("offsetMm", "Tracker is right of the middle by, mm (left: -)")}
          </div>
          <p className="stp-muted stp-lh">
            This changes the setup in the tracker itself. It forgets it without power, so the values are kept in this browser and
            written back on the next connect.
          </p>
          {"error" in entered ? (
            <p className="stp-muted">{entered.error}</p>
          ) : (
            <>
              {entered.warning && <p className="stp-orange">{entered.warning}</p>}
              <p className="stp-mono stp-lh">
                Now: {held ? `${now}, ${cornersText(held)}` : now}
                <br />
                New: {sizeText(entered.corners)}, {cornersText(entered.corners)}
              </p>
            </>
          )}
          <button
            type="button"
            className="stp-btn stp-btn-outline stp-btn-sm stp-self-start"
            disabled={busy || "error" in entered}
            onClick={() => "corners" in entered && void write(entered.corners)}
          >
            {busy ? "Writing…" : "Write this to the tracker"}
          </button>
        </div>
      </details>
      {aligning && (
        <MarkAlign
          widthMm={fields.widthMm}
          onUse={(l) => {
            setFields((f) => withLinedUp(f, l));
            setAligning(false);
          }}
          onClose={(text) => {
            setAligning(false);
            if (text) setNote({ ok: false, text });
          }}
        />
      )}
      {note && (
        <p className={`stp-small stp-lh ${note.ok ? "stp-soft" : "stp-orange"}`} role={note.ok ? "status" : "alert"}>
          {note.text}
        </p>
      )}
      {note?.raw && <pre className="stp-small stp-calib-details">{note.raw}</pre>}
    </div>
  );
}
