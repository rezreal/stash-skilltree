// A reward video on stash's scene player (skilltree=reward): the clip plays
// as in plain stash, with a small label. There is no session behind it - no
// camera, microphone, checks, prompts, locks, nudges or writer - so nothing
// can fail or count. The only write is the start of the reward's day
// (usePlayData's start): the first play is held until it is stored.
// At the day boundary a clip that is playing may finish; then it is locked.
import { rewardMayPlay, rewardStatus, rewardUntil } from "../play/rewards.ts";
import { router } from "../player/api.ts";
import { errorText, PLAY_ROUTE, useNow } from "../player/common.tsx";
import { formatCoins } from "../player/format.ts";
import { clock, REWARD_LABEL, rewardTimeLeft } from "../player/rewardView.ts";
import { usePlayData } from "../player/usePlayData.ts";
import { OverlayInteractive } from "../stashplayer/OverlayHost.tsx";
import type { StashPlayerContext } from "../stashplayer/patch.tsx";
import { lockSkipButtons } from "../stashplayer/skipLock.ts";
import { rewardHudModel } from "../xr/hudModel.ts";
import { useStashXR, useXRFocus, XRWatchButtons } from "../xr/useXRWatch.tsx";
import { PunishBlocked, usePunishGate } from "./PunishGate.tsx";
import { Notice, Root, useAutoFullscreen } from "./StashSession.tsx";

type Access =
  | { status: "asking" }
  | { status: "starting" }
  | { status: "open"; until: Date }
  | { status: "locked" }
  | { status: "error"; error: string };

export function RewardOverlay(props: { ctx: StashPlayerContext }) {
  const { handle, sceneId } = props.ctx;
  const { Link } = router();
  const { state, reload, start, punish } = usePlayData();
  const [access, setAccess] = React.useState<Access>({ status: "asking" });
  const [ended, setEnded] = React.useState(false);
  const endedRef = React.useRef(false);
  const nowMs = useNow(30_000);
  useAutoFullscreen(props.ctx);
  // stash's next / previous buttons lead nowhere here
  React.useEffect(() => lockSkipButtons(handle), [handle]);

  const data = state.status === "ready" ? state.data : undefined;
  // an open punishment video comes first
  const gate = usePunishGate(data, { sceneId, punishment: false, attempt: 0, check: punish.check });
  const stored = data?.rewards && rewardStatus(data.rewards.state, new Date(nowMs), data.dayStartHour);
  // not this viewer's reward, or its day was over before it was opened
  const mine = stored !== undefined && stored.status !== "none" && stored.sceneId === sceneId;
  const locked = access.status === "locked" || (access.status !== "open" && data !== undefined && !mine);
  const until = access.status === "open" ? access.until : undefined;

  /** the hold lets go; set before play() below, as its listener may still be there then */
  const openRef = React.useRef(false);
  const begin = React.useCallback(() => {
    setAccess({ status: "starting" });
    start(sceneId).then(
      (u) => {
        openRef.current = u !== undefined;
        setAccess(u ? { status: "open", until: u } : { status: "locked" });
        if (u) void handle.play();
      },
      (err: unknown) => setAccess({ status: "error", error: errorText(err) }),
    );
  }, [start, sceneId, handle]);

  /** play was pressed (or autoplay ran) while the clip was held */
  const wanted = React.useRef(false);
  // held until the start is stored
  const canBegin = data !== undefined && !locked && gate.status === "open" && access.status === "asking";
  React.useEffect(() => {
    if (until) return;
    let begun = false;
    const hold = () => {
      if (openRef.current || handle.paused()) return;
      handle.pause({ byPlugin: true });
      wanted.current = true;
      if (canBegin && !begun) {
        begun = true;
        begin();
      }
    };
    if (canBegin && wanted.current) {
      begun = true;
      begin();
    }
    hold();
    return handle.onEvent("play", hold);
  }, [handle, until, canBegin, begin]);

  React.useEffect(() => {
    if (!until) return;
    const mark = (v: boolean) => {
      endedRef.current = v;
      setEnded(v);
    };
    // the hold above takes over again
    const lock = () => {
      openRef.current = false;
      setAccess({ status: "locked" });
    };
    const offEnded = handle.onEvent("ended", () => {
      mark(true);
      if (!rewardMayPlay(until, new Date(), true)) lock();
    });
    const offPlay = handle.onEvent("play", () => {
      if (rewardMayPlay(until, new Date(), endedRef.current)) {
        mark(false);
        return;
      }
      handle.pause({ byPlugin: true });
      lock();
    });
    return () => {
      offEnded();
      offPlay();
    };
  }, [handle, until]);

  const again = () => {
    try {
      handle.player()?.currentTime(0);
    } catch {
      // no player: play starts wherever the video is
    }
    void handle.play();
  };

  const xr = useStashXR();
  useXRFocus({
    xr,
    enabled: true,
    sceneId,
    getVideo: () => handle.video(),
    getModel: () =>
      rewardHudModel({
        coins: formatCoins(data?.ledger.balance ?? 0),
        ...(until ? { openUntil: clock(until) } : {}),
        end: locked ? "locked" : ended ? "finished" : undefined,
      }),
    onAction: (a) => {
      if (a === "retry") again();
    },
  });

  if (state.status === "loading") {
    return (
      <Root>
        <Notice>
          <span className="spinner-border spinner-border-sm mr-2" aria-hidden="true" />
          Skilltree: {state.message}
        </Notice>
      </Root>
    );
  }
  if (state.status === "error" || access.status === "error") {
    const fail = access.status === "error" ? access.error : state.status === "error" ? state.error : "";
    return (
      <Root>
        <Notice tone="error" interactive>
          <span role="alert">Skilltree could not start the reward: {fail}</span>
          <button
            type="button"
            className="stp-btn stp-btn-outline stp-btn-sm"
            onClick={() => (access.status === "error" ? begin() : void reload())}
          >
            Retry
          </button>
        </Notice>
      </Root>
    );
  }
  if (gate.status === "blocked" && !until) {
    return (
      <Root>
        <PunishBlocked gate={gate} />
      </Root>
    );
  }
  if (locked || ended) {
    return (
      <Root>
        <div className="stp-overlay stp-sp-active" role="dialog" aria-labelledby="stp-sp-reward-title">
          <div id="stp-sp-reward-title" className="stp-overlay-title">
            {!locked ? "That was your reward" : ended ? "That was your reward, and its day is over" : "This clip isn’t open as a reward"}
          </div>
          <div className="stp-soft">
            {!locked && until
              ? `It stays open for another ${rewardTimeLeft(until, nowMs)}. Nothing was counted.`
              : ended
                ? "Nothing was counted. You can earn the next one."
                : "Its day is over, or it is a different one. You can still watch it as a normal clip once it is suggested."}
          </div>
          <div className="stp-overlay-actions">
            <Link to={PLAY_ROUTE} className="stp-btn stp-btn-orange">
              Back to choices
            </Link>
            {!locked && (
              <button type="button" className="stp-btn stp-btn-outline" onClick={again}>
                Watch again
              </button>
            )}
          </div>
        </div>
      </Root>
    );
  }
  const closes = until ?? (stored?.status === "open" ? stored.until : rewardUntil(new Date(nowMs), state.status === "ready" ? state.data.dayStartHour : undefined));
  return (
    <Root>
      <div className="stp-sp-top">
        <div className="stp-sp-bar is-unscored">
          <span className="stp-sp-state stp-tone-gold" role="status" title="A reward video: no checks, and nothing is saved">
            {REWARD_LABEL}
          </span>
          <OverlayInteractive className="stp-sp-actions stp-sp-unscored-actions">
            <span className="stp-sp-notice">Open until {clock(closes)}</span>
            <XRWatchButtons xr={xr} />
            <Link to={PLAY_ROUTE} className="stp-sp-chip">
              Back to choices
            </Link>
          </OverlayInteractive>
        </div>
      </div>
    </Root>
  );
}
