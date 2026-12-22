// Spiral Visualizer (separate plugin, repo stash-spiral-visualizer): draws
// spirals over stash's player for audio-only scenes. While one runs, the
// attention check asks for more than "on the video": the gaze has to stay at
// the spiral's centre. Optional: without the plugin nothing changes. Pure
// apart from spiralBox.
//
// - Running: window.stashSpiralViz.status() (its hook contract), read on
//   every session tick: active, for this scene, not in its VR player, and a
//   visual with a centre to look at. MilkDrop presets have none.
// - Where: the visuals fill their stage inside the video.js root (not only
//   the picture), and every spiral is centred in it.
// - Region: the screen_center gaze target grown by the margin the attention
//   check allows around the video, so tracker error is forgiven as usual.
// - Prompts first: while a prompt sends the eyes or the head elsewhere, or
//   has a phrase to read, only the usual attention check applies.
import type { DOMRectLike } from "../gaze/types.ts";
import { DEFAULT_GAZE_ATTENTION } from "../gaze/types.ts";
import { targetRegion, videoContentRect } from "../prompts/regions.ts";
import { activeAt } from "../prompts/specs.ts";
import type { PromptAction, PromptSpec, Region, VideoBox } from "../prompts/types.ts";

/** window.stashSpiralViz, as much as we use */
export interface SpiralVizLike {
  status?(): unknown;
}

declare global {
  interface Window {
    stashSpiralViz?: SpiralVizLike;
  }
}

/** visuals with a centre: the spiral models and the rings fallback (not "butterchurn") */
const CENTRED_RENDERERS: readonly string[] = ["spiral", "rings"];

/** A spiral is showing over the player for this scene. */
export function spiralRunning(viz: SpiralVizLike | undefined, sceneId: string): boolean {
  let s: unknown;
  try {
    s = viz?.status?.();
  } catch {
    return false;
  }
  if (typeof s !== "object" || s === null) return false;
  const st = s as Record<string, unknown>;
  return st.active === true && st.vr !== true && st.sceneId === sceneId && CENTRED_RENDERERS.includes(st.renderer as string);
}

/** Actions done facing the screen with the eyes open: they go with looking at the centre. */
const FACING_ACTIONS: ReadonlySet<PromptAction> = new Set<PromptAction>([
  "eyes_open",
  "still",
  "mouth_open",
  "mouth_closed",
  "hand_to_mouth",
  "stroking",
  "hands_off",
  "blink",
  "no_blink",
  "smile",
  "sit",
  "edge",
  "no_orgasm",
  "orgasm",
]);

/**
 * The prompt goes with looking at the centre. Not: gaze prompts (they have
 * their own target), phrases to read off the banner, and actions that close
 * the eyes or move the head.
 */
export function allowsSpiralCentre(spec: Pick<PromptSpec, "check" | "action">): boolean {
  return spec.check === "action" && spec.action !== undefined && FACING_ACTIONS.has(spec.action);
}

/** The gaze has to stay at the centre now: a spiral runs and no active prompt asks for something else. */
export function wantsSpiralCentre(input: {
  viz: SpiralVizLike | undefined;
  sceneId: string;
  specs: readonly PromptSpec[];
  /** video seconds; undefined while unknown */
  videoTime: number | undefined;
}): boolean {
  if (!spiralRunning(input.viz, input.sceneId)) return false;
  return input.videoTime === undefined || activeAt([...input.specs], input.videoTime).every(allowsSpiralCentre);
}

/** Where to look, in viewport px: an ellipse at the centre of the picture in `box`. */
export function spiralCentreRegion(box: VideoBox): Extract<Region, { kind: "ellipse" }> | undefined {
  const r = videoContentRect(box);
  if (!(r.width > 0) || !(r.height > 0)) return undefined;
  const region = targetRegion("screen_center", { videoTime: 0, poses: [], faces: [], hands: [] }, box);
  if (region?.kind !== "ellipse") return undefined;
  const margin = DEFAULT_GAZE_ATTENTION.marginPx;
  return { ...region, rx: region.rx + margin, ry: region.ry + margin };
}

/** The visuals' stage in the player; without one, the video's picture. */
export function spiralBox(container: Element | null, video: HTMLVideoElement | null): VideoBox | undefined {
  const box = (r: DOMRectLike, videoWidth: number, videoHeight: number): VideoBox => ({
    left: r.left,
    top: r.top,
    width: r.right - r.left,
    height: r.bottom - r.top,
    videoWidth,
    videoHeight,
  });
  const stage = container?.querySelector(".spiralviz-stage")?.getBoundingClientRect();
  if (stage && stage.width > 0 && stage.height > 0) return box(stage, 0, 0);
  return video ? box(video.getBoundingClientRect(), video.videoWidth, video.videoHeight) : undefined;
}
