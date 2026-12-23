// Reward videos on the choice screen: the run so far, the voucher, or the
// drawn clip and how long it stays open. Before the draw nothing says which
// clip it will be. Rendered only when a tag has st.kind=reward.
import { rewardPool, rewardStatus, rewardUntil, RUN_LENGTH, vouchers, withOutside } from "../play/rewards.ts";
import { stashUrl } from "../stash/client.ts";
import { skilltreeSceneUrl } from "../stashplayer/handoff.ts";
import { router } from "./api.ts";
import { errorText, useNow } from "./common.tsx";
import { lengthLabel, plural } from "./format.ts";
import { clock, emptyPoolText, rewardTimeLeft, RUN_HINT } from "./rewardView.ts";
import type { PlayActions, PlayData } from "./usePlayData.ts";

function Run(props: { run: number }) {
  return (
    <span className="stp-reward-run">
      <span className="stp-reward-pips" aria-hidden="true">
        {Array.from({ length: RUN_LENGTH }, (_, i) => (
          <span key={i} className={i < props.run ? "is-on" : undefined} />
        ))}
      </span>
      {props.run} of {RUN_LENGTH} very good clips
    </span>
  );
}

function GiftIcon() {
  return (
    <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden="true">
      <path d="M4 12v8h16v-8M3 8h18v4H3zM12 8v12M12 8S7.5 8 7.5 5.5 11 3.5 12 8c1-4.5 4.5-4.5 4.5-2.5S12 8 12 8z" />
    </svg>
  );
}

export function RewardCard(props: { data: PlayData; settle: PlayActions["settle"]; draw: PlayActions["draw"] }) {
  const { data, settle } = props;
  const { Link } = router();
  const rewards = data.rewards;
  const nowMs = useNow(30_000);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const [badThumb, setBadThumb] = React.useState<string | undefined>(undefined);

  // counting starts, or a clip's write to the tag is made up for
  const unsettled = rewards?.unsettled === true;
  React.useEffect(() => {
    if (!unsettled) return;
    void settle().catch((err: unknown) => setError(`Could not save the reward run: ${errorText(err)}`));
  }, [unsettled, settle]);

  const now = new Date(nowMs);
  const status = rewards ? rewardStatus(rewards.state, now, data.dayStartHour) : undefined;
  const library = React.useMemo(() => withOutside(data.library, rewards?.outside), [data]);
  const scene = status && status.status !== "none" ? library.scenes.find((s) => s.id === status.sceneId) : undefined;
  const left = rewards ? vouchers(rewards.state) : 0;
  // a waiting clip that is gone from stash or the tag is drawn again
  const lost = status?.status === "waiting" && !scene;
  const canDraw = lost || (status?.status === "none" && left > 0);
  const pool = React.useMemo(
    () => (rewards && canDraw ? rewardPool({ ...data, outside: rewards.outside, tags: rewards.tags, state: rewards.state, now: new Date() }) : undefined),
    [data, canDraw],
  );
  if (!rewards || !status) return null;

  const draw = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await props.draw(data);
    } catch (err) {
      setError(`Could not draw the reward: ${errorText(err)}`);
    }
    setBusy(false);
  };

  const problem = error && (
    <p className="stp-error stp-small" role="alert">
      {error}
    </p>
  );
  if (scene && status.status !== "none") {
    const until = status.status === "open" ? status.until : rewardUntil(now, data.dayStartHour);
    const names = scene.performerIds.map((id) => library.performers.find((p) => p.id === id)?.name).filter(Boolean).join(", ");
    return (
      <section className="stp-series-card stp-reward" aria-label="Your reward video">
        <div className="stp-series-thumb">
          {badThumb !== scene.id && (
            <img src={stashUrl(`scene/${scene.id}/screenshot`)} alt="" loading="lazy" onError={() => setBadThumb(scene.id)} />
          )}
          <span className="stp-duration stp-mono">{lengthLabel(scene.durationSec)}</span>
        </div>
        <div className="stp-series-body">
          <div className="stp-small stp-gold">Your reward video{names ? ` · ${names}` : ""}</div>
          <h2 className="stp-card-title">{scene.title || `Scene ${scene.id}`}</h2>
          <div className="stp-series-state">
            {status.status === "open"
              ? `Open until ${clock(until)}, another ${rewardTimeLeft(until, nowMs)}`
              : `Once started it stays open until ${clock(until)}, ${rewardTimeLeft(until, nowMs)} from now`}
          </div>
          <div className="stp-small stp-soft">No checks, and nothing is counted.</div>
          <div className="stp-small stp-muted">
            <Run run={rewards.state.run} />
            {left > 0 && ` · ${plural(left, "more reward")} after this one`}
          </div>
          {problem}
        </div>
        <div className="stp-series-action">
          <Link to={skilltreeSceneUrl(scene.id, { reward: true, autoplay: true })} className="stp-btn stp-btn-gold">
            {status.status === "open" ? "Watch again" : "Watch"}
          </Link>
        </div>
      </section>
    );
  }

  if (pool) {
    return (
      <section className="stp-series-card stp-reward is-voucher" aria-label="Reward video">
        <span className="stp-gold stp-reward-icon">
          <GiftIcon />
        </span>
        <div className="stp-series-body">
          <h2 className="stp-card-title">
            {lost ? "Your reward clip is no longer there" : left > 1 ? `You earned ${left} reward videos` : "You earned a reward video"}
          </h2>
          <div className="stp-soft">
            {pool.clips.length === 0
              ? `${emptyPoolText(pool)} ${lost ? "You can draw another one then." : "Your reward is kept until there is one to draw."}`
              : lost
                ? "Draw another one; it doesn't cost you a reward."
                : "One clip is drawn at random. It asks nothing of you and stays open for the day you start it."}
          </div>
          <div className="stp-small stp-muted">
            <Run run={rewards.state.run} />
          </div>
          {problem}
        </div>
        {pool.clips.length > 0 && (
          <div className="stp-series-action">
            <button type="button" className="stp-btn stp-btn-gold" disabled={busy} onClick={() => void draw()}>
              {busy ? "Drawing…" : "Draw"}
            </button>
          </div>
        )}
      </section>
    );
  }

  return (
    <section className="stp-reward-line" aria-label="Reward video">
      <strong>Reward video</strong>
      <Run run={rewards.state.run} />
      <span className="stp-small stp-muted">{RUN_HINT}</span>
      {problem}
    </section>
  );
}
