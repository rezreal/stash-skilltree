// The zones the webcam test page draws into the camera picture: the cheeks
// (slap_face), the lips (kiss_screen) and the throat (hand_on_throat), as the
// checks place them, lit while the check sees the gesture there. Pure.

import { cheekOutline, throatOutline } from "../perception/gestureZones.ts";
import { cameraOf } from "../prompts/cameraPick.ts";
import type { NormPoint, ViewerAction, ViewerFrame } from "../prompts/types.ts";
import type { WebcamCheckRow } from "./webcamTest.ts";

/** The checks that judge a place on the face or neck. */
export const ZONE_ACTIONS = ["slap_face", "kiss_screen", "hand_on_throat"] as const satisfies readonly ViewerAction[];

export interface ZoneMark {
  id: "cheek-left" | "cheek-right" | "lips" | "throat";
  /** the outline, normalized frame coordinates (unmirrored) */
  points: NormPoint[];
  lit: boolean;
}

/** the lips' outline is this much larger than the mouth, and this high for its width */
const LIPS = { width: 1.3, height: 0.7, points: 24 } as const;

function lipsOutline(lips: NonNullable<ViewerFrame["lips"]>, aspect: number): NormPoint[] {
  const w = lips.half * LIPS.width;
  return Array.from({ length: LIPS.points }, (_, i) => {
    const a = (2 * Math.PI * i) / LIPS.points;
    return { x: lips.x + w * Math.cos(a), y: lips.y + w * aspect * LIPS.height * Math.sin(a) };
  });
}

/** The zones of these rows' checks in one camera's picture; rows of other checks draw nothing. */
export function zoneMarks(frame: ViewerFrame, rows: readonly WebcamCheckRow[]): ZoneMark[] {
  const marks: ZoneMark[] = [];
  const row = (a: ViewerAction) => rows.find((r) => r.action === a);
  /** seen by the check, on the camera it goes by */
  const lit = (r: WebcamCheckRow) => (r.state === "detected" || r.state === "holding") && (r.camera === undefined || r.camera === cameraOf(frame));
  const slap = row("slap_face");
  if (slap && frame.head) {
    for (const side of [0, 1] as const) {
      marks.push({ id: side === 0 ? "cheek-left" : "cheek-right", points: cheekOutline(frame.head, side), lit: lit(slap) && slap.cheek === side });
    }
  }
  const kiss = row("kiss_screen");
  if (kiss && frame.lips) marks.push({ id: "lips", points: lipsOutline(frame.lips, frame.aspect ?? 4 / 3), lit: lit(kiss) });
  const throat = row("hand_on_throat");
  if (throat && frame.head) marks.push({ id: "throat", points: throatOutline(frame.head), lit: lit(throat) });
  return marks;
}
