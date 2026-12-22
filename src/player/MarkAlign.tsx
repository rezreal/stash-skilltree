// Two lines to put over the marks on the tracker, in fullscreen so that they
// run down to the picture's lower edge. Nothing is written from here: the
// result goes into the setup form.
import type * as ReactTypes from "react";
import { linedUp, mmText, type KnownLength, type LinedUp, type MarkLines } from "./displaySetup.ts";
import { settleStage, type Stage } from "./settle.ts";
import { loadMarksMm, saveMarksMm } from "./storage.ts";

const clamp = (v: number) => Math.min(1, Math.max(0, v));

export function MarkAlign(props: {
  /** the picture width already in the form, used when the marks' distance isn't known */
  widthMm: string;
  onUse: (l: LinedUp) => void;
  onClose: (message?: string) => void;
}) {
  const rootRef = React.useRef<HTMLDivElement | null>(null);
  const [stage, setStage] = React.useState<Stage | undefined>(undefined);
  const [lines, setLines] = React.useState<MarkLines>({ a: 0.35, b: 0.65 });
  const [known, setKnown] = React.useState<KnownLength>(() => {
    const marks = loadMarksMm();
    return marks || !props.widthMm ? { of: "marks", mm: marks } : { of: "width", mm: props.widthMm };
  });
  const close = React.useRef(props.onClose);
  close.current = props.onClose;

  React.useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let gone = false;
    const onChange = () => {
      if (!gone && document.fullscreenElement !== el) close.current(); // Esc
    };
    void (async () => {
      try {
        await el.requestFullscreen();
      } catch {
        if (!gone) close.current("The browser refused fullscreen, which the lines need. Enter the size instead.");
        return;
      }
      if (gone) return;
      document.addEventListener("fullscreenchange", onChange);
      const settled = await settleStage(el);
      if (gone) return;
      if (settled) setStage(settled);
      else close.current("The window kept changing its size. Try again.");
    })();
    return () => {
      gone = true;
      document.removeEventListener("fullscreenchange", onChange);
      if (document.fullscreenElement === el) void document.exitFullscreen().catch(() => undefined);
    };
  }, []);

  const result = stage && linedUp(lines, known, stage.display);

  const line = (key: keyof MarkLines, label: string) => {
    const move = (v: number) => setLines((l) => ({ ...l, [key]: clamp(v) }));
    return (
      <div
        className="stp-mark-line"
        style={{ left: `${lines[key] * 100}%` }}
        role="slider"
        tabIndex={0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(lines[key] * 1000) / 10}
        onPointerDown={(e: ReactTypes.PointerEvent<HTMLDivElement>) => {
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e: ReactTypes.PointerEvent<HTMLDivElement>) => {
          if (stage && e.currentTarget.hasPointerCapture(e.pointerId)) move((e.clientX - stage.left) / stage.width);
        }}
        onKeyDown={(e: ReactTypes.KeyboardEvent) => {
          const dir = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
          if (!dir || !stage) return;
          e.preventDefault();
          move(lines[key] + (dir * (e.shiftKey ? 10 : 1)) / stage.width);
        }}
      />
    );
  };

  const length = (of: KnownLength["of"], label: string) => (
    <label className="stp-field">
      <span>{label}</span>
      <input
        type="text"
        inputMode="decimal"
        value={known.of === of ? known.mm : result ? mmText(of === "marks" ? result.marksMm : result.widthMm) : ""}
        onChange={(e) => setKnown({ of, mm: e.currentTarget.value })}
      />
    </label>
  );

  return (
    <div ref={rootRef} className="stp-mark-align" role="dialog" aria-label="Line up with the marks on the tracker">
      {!stage ? (
        <p role="status">Waiting for fullscreen…</p>
      ) : (
        <>
          <div className="stp-mark-card stp-small">
            <p className="stp-lh">
              Drag each line exactly above one of the two marks on the tracker. For fine steps click a line and use ← and →
              (with Shift: 10 px).
            </p>
            <p className="stp-lh stp-muted">
              Then fill in one of these lengths, the other follows. The distance between the marks only has to be measured once.
            </p>
            <div className="stp-form-grid">
              {length("marks", "Between the marks, mm")}
              {length("width", "Picture width, mm")}
            </div>
            <p className="stp-mono" role="status">
              {result
                ? `Picture ${mmText(result.widthMm)}×${mmText(result.heightMm)} mm, tracker ${mmText(Math.abs(result.offsetMm))} mm ${result.offsetMm < 0 ? "left" : "right"} of the middle`
                : "One length is missing."}
            </p>
            <div className="stp-overlay-actions">
              <button
                type="button"
                className="stp-btn stp-btn-orange stp-btn-sm"
                disabled={!result}
                onClick={() => {
                  if (!result) return;
                  saveMarksMm(result.marksMm);
                  props.onUse(result);
                }}
              >
                Use these values
              </button>
              <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={() => props.onClose()}>
                Cancel
              </button>
            </div>
          </div>
          {line("a", "First line")}
          {line("b", "Second line")}
        </>
      )}
    </div>
  );
}
