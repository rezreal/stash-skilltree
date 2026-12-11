// Watching a Skilltree clip in a headset through stash-webxr (window.stashXR,
// README "Watching in VR and AR"): stash-webxr shows this page's video in its
// focus mode (VR: a dark void, AR: passthrough around the video) and the HUD
// canvas under it; the session keeps running on this page as on the desktop
// (locks, checks and writes on stash's own <video>). Everything is
// feature-detected: without stashXR, or one without enter / focusVideo, none
// of this shows.
import type { StashXRHost } from "../gaze/webxr.ts";
import { setXRPageVideo } from "../gaze/webxr.ts";
import { drawHud, hitTestHud, hudKey, layoutHud, HUD_HEIGHT, HUD_WIDTH, type HudAction, type HudLayout, type HudModel } from "./hud.ts";

function currentHost(): StashXRHost | undefined {
  return (globalThis.window as Window | undefined)?.stashXR;
}

export interface StashXRState {
  host: StashXRHost | undefined;
  /** an immersive session runs */
  live: boolean;
  /** modes the browser offers; undefined until known (or without supports()) */
  supports: { vr: boolean; ar: boolean } | undefined;
}

/** window.stashXR and its session, kept current. */
export function useStashXR(): StashXRState {
  const [host, setHost] = React.useState<StashXRHost | undefined>(currentHost);
  const [live, setLive] = React.useState(() => currentHost()?.session != null);
  const [supports, setSupports] = React.useState<{ vr: boolean; ar: boolean } | undefined>(undefined);
  React.useEffect(() => {
    if (host) return;
    const onReady = () => setHost(currentHost());
    window.addEventListener("stashxr:ready", onReady);
    onReady();
    return () => window.removeEventListener("stashxr:ready", onReady);
  }, [host]);
  React.useEffect(() => {
    if (!host) return;
    const off = host.onSession((s) => setLive(s != null));
    setLive(host.session != null);
    let alive = true;
    host
      .supports?.()
      .then((s) => alive && setSupports(s))
      .catch(() => undefined);
    return () => {
      alive = false;
      off();
    };
  }, [host]);
  return { host, live, supports };
}

/** stash-webxr can run a Skilltree clip in its focus mode */
export function canWatchInXR(host: StashXRHost | undefined): boolean {
  return !!host && typeof host.enter === "function" && typeof host.focusVideo === "function";
}

/** The "Watch in VR" / "Watch in AR" buttons (top bar), shown when stash-webxr can host the clip. */
export function XRWatchButtons(props: { xr: StashXRState; disabled?: boolean }) {
  const { host, live, supports } = props.xr;
  const [error, setError] = React.useState<string | undefined>(undefined);
  if (!canWatchInXR(host) || live) return null;
  const modes: ("vr" | "ar")[] = supports ? (["vr", "ar"] as const).filter((m) => supports[m]) : ["vr"];
  if (modes.length === 0) return null;
  const enter = (mode: "vr" | "ar") => {
    setError(undefined);
    host!
      .enter!({ mode })
      .then((ok) => {
        if (!ok) setError(`The headset didn't start ${mode.toUpperCase()}.`);
      })
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  };
  return (
    <>
      {modes.map((m) => (
        <button
          key={m}
          type="button"
          className="stp-sp-chip stp-tone-blue"
          disabled={props.disabled}
          onClick={() => enter(m)}
          title={m === "vr" ? "Watch in VR: only the video, in the dark" : "Watch in AR: the video in your room (passthrough)"}
        >
          {m === "vr" ? "Watch in VR" : "Watch in AR"}
        </button>
      ))}
      {error && (
        <span className="stp-sp-notice is-warning" role="status">
          {error}
        </span>
      )}
    </>
  );
}

const HUD_POLL_MS = 100;

/**
 * While an immersive session runs: hands this page's video to stash-webxr's
 * focus mode, maps head gaze onto it, and keeps the HUD canvas drawn from
 * `getModel` (polled, redrawn only on change). Selects on the HUD's buttons
 * call `onAction`. Everything is released when the session ends, `enabled`
 * turns false or the component unmounts.
 */
export function useXRFocus(opts: {
  xr: StashXRState;
  enabled: boolean;
  sceneId: string;
  getVideo: () => HTMLVideoElement | null;
  getModel: () => HudModel;
  onAction: (a: HudAction) => void;
}): void {
  const { host, live } = opts.xr;
  const ref = React.useRef(opts);
  ref.current = opts;
  const active = opts.enabled && live && canWatchInXR(host);

  React.useEffect(() => {
    if (!active || !host) return;
    const getVideo = () => ref.current.getVideo();
    let release: (() => void) | undefined;
    try {
      release = host.focusVideo!({ video: getVideo, sceneId: ref.current.sceneId });
    } catch (err) {
      console.error("[skilltree] stashXR.focusVideo failed", err);
    }
    setXRPageVideo(() => {
      const v = getVideo();
      if (!v || !v.videoWidth || !v.videoHeight) return undefined;
      const r = v.getBoundingClientRect();
      return { rect: { left: r.left, top: r.top, width: r.width, height: r.height }, videoWidth: v.videoWidth, videoHeight: v.videoHeight };
    });

    let hud: ReturnType<NonNullable<StashXRHost["hud"]>> | undefined;
    let offSelect: (() => void) | undefined;
    let timer = 0;
    const canvas = document.createElement("canvas");
    canvas.width = HUD_WIDTH;
    canvas.height = HUD_HEIGHT;
    const ctx = canvas.getContext("2d");
    if (host.hud && ctx) {
      try {
        hud = host.hud(canvas, { placement: "below", widthM: 1.6 });
      } catch (err) {
        console.error("[skilltree] stashXR.hud failed", err);
      }
    }
    if (hud && ctx) {
      let key = "";
      let layout: HudLayout | undefined;
      const draw = () => {
        let model: HudModel;
        try {
          model = ref.current.getModel();
        } catch (err) {
          console.error("[skilltree] HUD model failed", err);
          return;
        }
        const k = hudKey(model);
        if (k === key) return;
        key = k;
        layout = layoutHud(model, HUD_WIDTH, HUD_HEIGHT);
        drawHud(ctx, model, layout);
        hud!.update();
      };
      draw();
      timer = window.setInterval(draw, HUD_POLL_MS);
      offSelect = hud.onSelect((x, y) => {
        const a = layout ? hitTestHud(layout, x, y) : undefined;
        if (a) ref.current.onAction(a);
      });
    }
    return () => {
      window.clearInterval(timer);
      offSelect?.();
      hud?.remove();
      setXRPageVideo(null);
      release?.();
    };
  }, [active, host]);
}
