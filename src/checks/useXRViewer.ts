// WebXR hand tracking for React (src/perception/xrViewer.ts): one shared
// source (module state) listening to window.stashXR while any component has
// `enabled`. It never starts an XR session itself: that is stash-webxr's.
import { createXRViewer, type XRHandsState, type XRViewer } from "../perception/xrViewer.ts";
import type { ViewerFrame } from "../prompts/types.ts";

export interface XRViewerHandle {
  state: XRHandsState;
  /** an XR session tracks hands right now: action prompts use it instead of the webcam */
  live(): boolean;
  latest(): ViewerFrame | null;
  subscribe(cb: (f: ViewerFrame) => void): () => void;
}

let shared: { viewer: XRViewer; users: number } | undefined;

function acquire(): { viewer: XRViewer; release: () => void } {
  if (!shared) shared = { viewer: createXRViewer(), users: 0 };
  const s = shared;
  if (s.users++ === 0) s.viewer.start();
  let released = false;
  return {
    viewer: s.viewer,
    release: () => {
      if (released) return;
      released = true;
      if (--s.users === 0) s.viewer.stop();
    },
  };
}

/** The shared XR viewer (created on first use, not started). */
export function xrViewer(): XRViewer {
  if (!shared) shared = { viewer: createXRViewer(), users: 0 };
  return shared.viewer;
}

export function useXRViewer(opts: { enabled: boolean }): XRViewerHandle {
  const viewer = xrViewer();
  const [state, setState] = React.useState<XRHandsState>(() => viewer.state());

  React.useEffect(() => {
    if (!opts.enabled) return;
    const { release } = acquire();
    const sync = () => setState(viewer.state());
    const off = viewer.onChange(sync);
    sync();
    return () => {
      off();
      release();
      setState(viewer.state());
    };
  }, [viewer, opts.enabled]);

  return React.useMemo<XRViewerHandle>(
    () => ({
      state,
      live: () => viewer.live(),
      latest: () => viewer.latest(),
      subscribe: (cb) => viewer.subscribe(cb),
    }),
    [viewer, state],
  );
}
