// How well the tracker sees the eyes right now, for getting into position
// before a calibration. Pure, tested under node --test.
import type { GazeSample } from "../gaze/types.ts";

/** the time looked back on, ms */
export const EYE_CHECK_MS = 2000;
/** below this share the tracker's own calibration is likely to reject points */
export const EYES_GOOD = 0.8;

export interface EyeCheckView {
  /** share of the samples with the eye found, 0..1 */
  left: number;
  right: number;
  /** from the tracker, when it says */
  distanceCm?: number;
  good: boolean;
  text: string;
  advice?: string;
}

const pct = (v: number) => `${Math.round(v * 100)} %`;

/** `samples` = those of the last EYE_CHECK_MS */
export function eyeCheck(samples: readonly GazeSample[]): EyeCheckView {
  const n = samples.length;
  if (n === 0) {
    return { left: 0, right: 0, good: false, text: "No data from the tracker.", advice: "Unplug it and connect it again." };
  }
  const share = (eye: "left" | "right") => samples.filter((s) => s.eyes?.[eye]).length / n;
  const left = share("left");
  const right = share("right");
  const mm = samples.map((s) => s.eyes?.distanceMm).filter((v): v is number => v !== undefined).sort((a, b) => a - b);
  const distanceCm = mm.length ? Math.round(mm[mm.length >> 1]! / 10) : undefined;
  const good = left >= EYES_GOOD && right >= EYES_GOOD;
  const view: EyeCheckView = {
    left,
    right,
    good,
    text: `Left eye ${pct(left)} · right eye ${pct(right)}${distanceCm !== undefined ? ` · ${distanceCm} cm away` : ""}`,
  };
  if (distanceCm !== undefined) view.distanceCm = distanceCm;
  if (good) return view;
  if (distanceCm !== undefined && distanceCm < 50) view.advice = "You are too close: move back to 50 to 80 cm.";
  else if (distanceCm !== undefined && distanceCm > 90) view.advice = "You are too far away: move closer, to 50 to 80 cm.";
  else {
    view.advice =
      "Sit in the middle in front of the tracker, 50 to 80 cm away, and tilt it so that it points at your face. " +
      "Sunlight, reflections on glasses and a weak USB hub also get in its way.";
  }
  return view;
}
