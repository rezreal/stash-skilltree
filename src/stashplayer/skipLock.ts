// No next/previous video buttons while a Skilltree session runs, ranked or
// not: they leave the clip for another scene of stash's queue.
//
// Stash adds both to the control bar only (PlaylistButtons.ts, class
// .vjs-skip-button; the big centre group has just play and the 10 s
// buttons). display: none also takes them out of the tab order, and since
// they are gone for the whole session nothing reflows midway.
// Only the buttons go: the media keys, the OS media controls and stash's
// "p n" / "p p" / "p r" shortcuts still change the scene.
// Not to be confused with video.js 8's own .vjs-skip-forward-10 and
// .vjs-skip-backward-10, the 10 s buttons, which belong to ./seekLock.ts.
import type { VideoHandle } from "./videoHandle.ts";

export const SKIP_LOCK_CLASS = "skilltree-noskip";
export const SKIP_LOCK_STYLE_ID = "skilltree-stashplayer-noskip";

export const SKIP_LOCK_CSS = `
.video-js.${SKIP_LOCK_CLASS} .vjs-skip-button {
  display: none !important;
}
`;

export interface SkipLockEnv {
  document: {
    getElementById(id: string): unknown;
    createElement(tag: string): { id: string; textContent: string | null };
    head: { appendChild(node: unknown): unknown } | null;
  };
}

interface ContainerLike {
  classList?: { add(c: string): void; remove(c: string): void };
}

function ensureStyle(doc: SkipLockEnv["document"]): void {
  if (doc.getElementById(SKIP_LOCK_STYLE_ID) || !doc.head) return;
  const style = doc.createElement("style");
  style.id = SKIP_LOCK_STYLE_ID;
  style.textContent = SKIP_LOCK_CSS;
  doc.head.appendChild(style);
}

/**
 * Hides the buttons and follows container replacements. Returns the unlock
 * function, which brings them back.
 */
export function lockSkipButtons(handle: VideoHandle, env?: SkipLockEnv): () => void {
  const doc = env?.document ?? (typeof document !== "undefined" ? (document as unknown as SkipLockEnv["document"]) : undefined);
  if (doc) ensureStyle(doc);

  let container: ContainerLike | null = null;
  const apply = () => {
    const next = handle.container() as unknown as ContainerLike | null;
    if (next === container) return;
    container?.classList?.remove(SKIP_LOCK_CLASS);
    next?.classList?.add(SKIP_LOCK_CLASS);
    container = next;
  };

  apply();
  const offPlay = handle.onEvent("play", apply);
  const offContainer = handle.onContainerChange(apply);

  return () => {
    offPlay();
    offContainer();
    container?.classList?.remove(SKIP_LOCK_CLASS);
    container = null;
  };
}
