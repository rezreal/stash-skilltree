// "Camera" in the play header: the way to the webcam test and the stroke
// calibration without Test mode or a running clip. Links only: the camera
// itself starts on those pages, on the viewer's click.
import { router } from "./api.ts";
import { STROKE_CAMERA_ROUTE, WEBCAM_TEST_ROUTE } from "./common.tsx";
import { loadStrokeCalibration } from "./storage.ts";

export function CameraMenu() {
  const { Link } = router();
  const [open, setOpen] = React.useState(false);
  // the header wraps, so the button can be at either edge: the menu opens inwards
  const [toRight, setToRight] = React.useState(false);
  const wrapRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  return (
    <div className="stp-sensor-wrap" ref={wrapRef}>
      <button
        type="button"
        className="stp-sensor-chip stp-tone-muted"
        aria-expanded={open}
        aria-controls="stp-camera-pop"
        onClick={(e) => {
          setToRight(e.currentTarget.getBoundingClientRect().left < window.innerWidth / 2);
          setOpen((o) => !o);
        }}
      >
        Camera
      </button>
      {open && (
        <div id="stp-camera-pop" className={`stp-sensor-pop is-menu${toRight ? " is-left" : ""}`} role="dialog" aria-label="Camera">
          <Link to={WEBCAM_TEST_ROUTE} className="stp-small stp-orange">
            Test the webcam
          </Link>
          <Link to={STROKE_CAMERA_ROUTE} className="stp-small stp-orange">
            {loadStrokeCalibration() ? "Recalibrate strokes" : "Calibrate strokes"}
          </Link>
        </div>
      )}
    </div>
  );
}
