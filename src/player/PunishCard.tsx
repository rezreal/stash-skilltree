// Punishment videos on the choice screen: the open one, which replaces every
// other choice, or one line with the fails so far. Rendered only when a tag
// has st.kind=punishment.
import type { DailySeriesCard } from "../play/index.ts";
import { punishPool } from "../play/punishments.ts";
import { withOutside } from "../play/rewards.ts";
import { stashUrl } from "../stash/client.ts";
import { skilltreeSceneUrl } from "../stashplayer/handoff.ts";
import { router } from "./api.ts";
import { errorText } from "./common.tsx";
import { lengthLabel } from "./format.ts";
import { failHint, noPunishmentText, seriesAtRisk } from "./punishView.ts";
import { clock } from "./rewardView.ts";
import type { PlayData, PunishActions } from "./usePlayData.ts";

/** Reads the tag again when the page opens: another tab or device may have changed it, or a write is to be made up for. */
export function usePunishCheck(data: PlayData, check: PunishActions["check"]): string | undefined {
  const [error, setError] = React.useState<string | undefined>(undefined);
  const has = data.punish !== undefined;
  React.useEffect(() => {
    if (!has) return;
    let live = true;
    check(data).then(
      () => live && setError(undefined),
      (err: unknown) => live && setError(`Could not check for a punishment video: ${errorText(err)}`),
    );
    return () => {
      live = false;
    };
  }, [has, check]);
  return error;
}

export function PunishCard(props: { data: PlayData; seriesCards: DailySeriesCard[] }) {
  const { data } = props;
  const { Link } = router();
  const [badThumb, setBadThumb] = React.useState<string | undefined>(undefined);
  const punish = data.punish;
  const id = punish?.state.sceneId;
  if (!punish || id === undefined) return null;
  const library = withOutside(data.library, punish.outside);
  const scene = library.scenes.find((s) => s.id === id);
  const names = (scene?.performerIds ?? []).map((p) => library.performers.find((x) => x.id === p)?.name).filter(Boolean).join(", ");
  const risk = seriesAtRisk(props.seriesCards);
  return (
    <section className="stp-punish" aria-labelledby="stp-punish-title">
      <article className="stp-series-card stp-punish-card">
        <div className="stp-series-thumb">
          {badThumb !== id && <img src={stashUrl(`scene/${id}/screenshot`)} alt="" onError={() => setBadThumb(id)} />}
          {scene && <span className="stp-duration stp-mono">{lengthLabel(scene.durationSec)}</span>}
        </div>
        <div className="stp-series-body">
          <div className="stp-small stp-tone-red">Your punishment video{names ? ` · ${names}` : ""}</div>
          <h2 className="stp-card-title" id="stp-punish-title">
            {scene?.title || `Scene ${id}`}
          </h2>
          <div className="stp-series-state">Nothing else starts here until you pass it.</div>
          <div className="stp-small stp-soft">
            The clip’s usual checks apply. It earns no coins and no progress. You can stop it at any time and come back later.
          </div>
        </div>
        <div className="stp-series-action">
          <Link to={skilltreeSceneUrl(id, { punishment: true, autoplay: true })} className="stp-btn stp-btn-orange">
            Watch
          </Link>
        </div>
      </article>
      {risk.map((c) => (
        <p key={c.series.groupId} className="stp-small stp-orange">
          {c.series.name}: today’s part is due by {clock(new Date(c.status.deadline!))}. If you don’t pass this in time,{" "}
          {c.series.reset === "step_back" ? "the series steps back a part." : "the series starts again."}
        </p>
      ))}
    </section>
  );
}

export function FailLine(props: { data: PlayData; error: string | undefined }) {
  const { data, error } = props;
  const punish = data.punish;
  const none = React.useMemo(
    () => punish && noPunishmentText(punishPool({ ...data, outside: punish.outside, tags: punish.tags, now: new Date() })),
    [data],
  );
  if (!punish) return null;
  return (
    <section className="stp-reward-line" aria-label="Punishment video">
      <strong>Failed clips</strong>
      <span>
        {punish.state.fails} of {punish.after}
      </span>
      <span className="stp-small stp-muted">{none ?? failHint(punish.after)}</span>
      {error && (
        <span className="stp-error stp-small" role="alert">
          {error}
        </span>
      )}
    </section>
  );
}
