// Before anything starts on the scene page: is a punishment video open? The
// tag is read again for each attempt, since another tab or device may have
// changed it. What already runs is never interrupted; the gate only holds what
// comes next. Without a punishment tag there is no gate and no request.
import type { ReactNode } from "react";
import { router } from "../player/api.ts";
import { errorText, PLAY_ROUTE } from "../player/common.tsx";
import type { PlayData, PunishActions } from "../player/usePlayData.ts";
import type { PunishState } from "../play/punishments.ts";
import { OverlayInteractive } from "../stashplayer/OverlayHost.tsx";
import { skilltreeSceneUrl } from "../stashplayer/handoff.ts";
import type { VideoHandle } from "../stashplayer/videoHandle.ts";

export type PunishGate =
  | { status: "checking" }
  /** go ahead */
  | { status: "open" }
  /** the punishment that has to be passed first */
  | { status: "blocked"; sceneId: string }
  /** opened as a punishment, but it isn't the open one (any more) */
  | { status: "done" };

export function usePunishGate(
  data: PlayData | undefined,
  opts: { sceneId: string; punishment: boolean; attempt: number; check: PunishActions["check"] },
): PunishGate {
  const { sceneId, punishment, attempt, check } = opts;
  const [result, setResult] = React.useState<{ attempt: number; state?: PunishState } | undefined>(undefined);
  const has = data?.punish !== undefined;
  const dataRef = React.useRef(data);
  dataRef.current = data;
  React.useEffect(() => {
    const now = dataRef.current;
    if (!has || !now) return;
    let live = true;
    // offline: what was loaded last decides
    void check(now)
      .catch(() => dataRef.current?.punish?.state)
      .then((state) => live && setResult({ attempt, state }));
    return () => {
      live = false;
    };
  }, [has, attempt, check]);
  if (!data) return { status: "checking" };
  if (!has) return punishment ? { status: "done" } : { status: "open" };
  if (!result || result.attempt !== attempt) return { status: "checking" };
  const open = result.state?.sceneId;
  if (punishment) return open === sceneId ? { status: "open" } : { status: "done" };
  return open === undefined ? { status: "open" } : { status: "blocked", sceneId: open };
}

function Panel(props: { title: string; text: ReactNode; children: ReactNode }) {
  return (
    <div className="stp-overlay stp-sp-active" role="alertdialog" aria-labelledby="stp-sp-punish-title">
      <div id="stp-sp-punish-title" className="stp-overlay-title">
        {props.title}
      </div>
      <div className="stp-soft">{props.text}</div>
      <div className="stp-overlay-actions">{props.children}</div>
    </div>
  );
}

export function PunishLink(props: { sceneId: string }) {
  const { Link } = router();
  return (
    <Link to={skilltreeSceneUrl(props.sceneId, { punishment: true, autoplay: true })} className="stp-btn stp-btn-orange">
      Go to your punishment
    </Link>
  );
}

/** Shown instead of a session while the gate is closed. */
export function PunishBlocked(props: { gate: PunishGate }) {
  const { Link } = router();
  const back = (primary: boolean) => (
    <Link to={PLAY_ROUTE} className={`stp-btn ${primary ? "stp-btn-orange" : "stp-btn-outline"}`}>
      Back to choices
    </Link>
  );
  if (props.gate.status === "blocked") {
    return (
      <Panel title="A punishment video is waiting" text="Nothing else starts until you pass it.">
        <PunishLink sceneId={props.gate.sceneId} />
        {back(false)}
      </Panel>
    );
  }
  return (
    <Panel title="This isn’t your punishment" text="It is already done, or another clip was drawn.">
      {back(true)}
    </Panel>
  );
}

/** how long the player has to report an error before the clip counts as broken: stash tries its other sources first */
const BROKEN_AFTER_MS = 5000;

/** The clip doesn't play at all. */
export function useVideoBroken(handle: VideoHandle, enabled: boolean): boolean {
  const [broken, setBroken] = React.useState(false);
  React.useEffect(() => {
    setBroken(false);
    if (!enabled) return;
    let since: number | undefined;
    const id = window.setInterval(() => {
      // decoding failed (3) or no source works (4); a lost connection is neither
      since = (handle.video()?.error?.code ?? 0) >= 3 ? (since ?? Date.now()) : undefined;
      setBroken(since !== undefined && Date.now() - since >= BROKEN_AFTER_MS);
    }, 500);
    return () => window.clearInterval(id);
  }, [handle, enabled]);
  return broken;
}

export function PunishBroken(props: { onRedraw: () => Promise<unknown> }) {
  const { useHistory } = router();
  const history = useHistory();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const redraw = () => {
    setBusy(true);
    setError(undefined);
    props.onRedraw().then(
      () => history.push(PLAY_ROUTE),
      (err: unknown) => {
        setBusy(false);
        setError(errorText(err));
      },
    );
  };
  return (
    <Panel title="This video doesn’t play" text="Another clip is drawn as your punishment. If there is no other, it is lifted.">
      <OverlayInteractive>
        <button type="button" className="stp-btn stp-btn-orange" disabled={busy} onClick={redraw}>
          {busy ? "Drawing…" : "Draw another clip"}
        </button>
      </OverlayInteractive>
      {error && (
        <span className="stp-error stp-small" role="alert">
          Could not draw another clip: {error}
        </span>
      )}
    </Panel>
  );
}
