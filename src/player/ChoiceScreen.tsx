// /skilltree/play: pick a performer, then choose the next clip from
// one or two suggestions (continue / explore / earn). Daily series sit above
// them as their own cards. The header's "Test mode" switch (per viewer,
// remembered) replaces them with the test panel (TestPanel.tsx): any scene
// in stash, run as a session that saves nothing. "Short on time" narrows the
// suggestions to clips that fit into a few minutes (suggestShort).
import type { ChangeEvent } from "react";
import type { Id } from "../core/types.ts";
import { parseNodeKey, topicDepth } from "../core/index.ts";
import { stashUrl } from "../stash/client.ts";
import {
  dailySeriesCards,
  localDayOf,
  parseStoredRegions,
  payForNode,
  playSeconds,
  policyForScene,
  startPerformers,
  suggest,
  suggestShort,
} from "../play/index.ts";
import type { DailySeriesCard } from "../play/index.ts";
import type { ShortPick, ShortResult, Streak, Suggestion, SuggestionResult } from "../play/types.ts";
import { router } from "./api.ts";
import {
  AUTHOR_ROUTE,
  Balance,
  CoinIcon,
  DataGate,
  PLAY_ROUTE,
  LockIcon,
  RefreshLine,
  TreeIcon,
  errorText,
  useNow,
} from "./common.tsx";
import { wantsSensor, watchUrl } from "../session/watchUrl.ts";
import { connectSensorForClip } from "./useTrack.ts";
import { dateLabel, formatDuration, formatFactor, formatMinutes, formatSignedCoins, lengthLabel, nodeLabel, plural, topicLabel } from "./format.ts";
import { GazeStatusChip } from "./GazeStatusChip.tsx";
import { SensorStatusChip } from "./SensorStatusChip.tsx";
import { performerGazeSummary } from "./gazeRegionsView.ts";
import { PerformerAvatar } from "./PerformerAvatar.tsx";
import { loadCurrentPerformer, loadTestMode, saveCurrentPerformer, saveTestMode } from "./storage.ts";
import { CameraMenu } from "./CameraMenu.tsx";
import { FailLine, PunishCard, usePunishCheck } from "./PunishCard.tsx";
import { RewardCard } from "./RewardCard.tsx";
import { TestPanel } from "./TestPanel.tsx";
import { EMPTY_TEST_LINK, SHORT_LIMITS, parsePlayLink, playLinkSearch, type PlayLink, type TestLink } from "./playLink.ts";
import { usePlayData, type PlayActions, type PlayData } from "./usePlayData.ts";
import { fogDepthRows } from "../ui/fogView.ts";
import {
  KIND_LABEL,
  blockedText,
  chronologyText,
  checkChips,
  costBadge,
  earnText,
  ledgerAmount,
  ledgerLabel,
  loopTimeText,
  reasonsText,
  recentEntries,
  runLabel,
  seriesPartLabel,
  seriesStateView,
  shortNoticeText,
  shortPickLabel,
  watchButtonLabel,
} from "./view.ts";

export function ChoiceScreen() {
  const { state, reload, settle, draw, punish } = usePlayData();
  return (
    <DataGate state={state} onRetry={() => void reload()}>
      {() =>
        state.status === "ready" ? (
          <ChoiceView
            data={state.data}
            refreshing={state.refreshing}
            refreshError={state.refreshError}
            reload={reload}
            settle={settle}
            draw={draw}
            punish={punish}
          />
        ) : null
      }
    </DataGate>
  );
}

interface ChoiceViewProps {
  data: PlayData;
  refreshing?: string;
  refreshError?: string;
  reload: () => Promise<void>;
  settle: PlayActions["settle"];
  draw: PlayActions["draw"];
  punish: PlayActions["punish"];
}

function ChoiceView(props: ChoiceViewProps) {
  const { data, reload } = props;
  const { useHistory, useLocation } = router();
  const history = useHistory();
  const location = useLocation();
  // The URL is the state: picking a performer, test mode and its search push
  // history entries, so back, forward and reload work (playLink.ts).
  const parsed = parsePlayLink(location.search);
  const go = (link: PlayLink, replace = false) => {
    const search = playLinkSearch(link);
    if (search === location.search) return;
    if (replace) history.replace(`${PLAY_ROUTE}${search}`);
    else history.push(`${PLAY_ROUTE}${search}`);
  };
  React.useEffect(() => {
    if (parsed.has.performer || parsed.has.test) {
      // a link becomes the remembered choice
      if (parsed.has.performer) saveCurrentPerformer(parsed.link.performer);
      if (parsed.has.test) saveTestMode(parsed.link.test !== undefined);
      return;
    }
    // a bare /skilltree/play (the nav entry) resumes where the viewer left off
    const stored = loadCurrentPerformer();
    if (loadTestMode()) go({ test: EMPTY_TEST_LINK }, true);
    else if (stored !== undefined) go({ performer: stored, short: parsed.link.short }, true);
  }, []);
  const linked = parsed.link.performer;
  const performerId = linked !== undefined && data.graph.performers.has(linked) ? linked : undefined;
  const testMode = parsed.link.test !== undefined;
  const testLink = parsed.link.test ?? EMPTY_TEST_LINK;
  const short = testMode ? undefined : parsed.link.short;
  const setShort = (minutes: number | undefined) => go({ performer: performerId, short: minutes });
  const choosePerformer = (id: Id | undefined) => {
    saveCurrentPerformer(id);
    go({ performer: id, short });
    window.scrollTo?.(0, 0);
  };
  const lastTest = React.useRef<TestLink>(testLink);
  if (testMode) lastTest.current = testLink;
  const setTestMode = (on: boolean) => {
    saveTestMode(on);
    const stored = loadCurrentPerformer();
    go(on ? { test: lastTest.current } : stored !== undefined ? { performer: stored } : {});
  };
  const onTestChange = (next: TestLink, typing: boolean) => go({ test: next }, typing);

  // daily series change at the day boundary: suggestions follow the day,
  // cards the clock
  const now = useNow(30_000);
  const today = localDayOf(new Date(now), data.dayStartHour);
  const baseInput = React.useMemo(
    () => ({
      graph: data.graph,
      progress: data.progress,
      visibility: data.visibility,
      library: data.library,
      policyTags: data.policyTags,
      ledger: data.ledger,
      streak: data.streak,
      edges: data.edges,
      now: new Date(),
      dayStartHour: data.dayStartHour,
    }),
    [data, today],
  );
  const result = React.useMemo(
    () => (performerId !== undefined ? suggest({ ...baseInput, performerId, max: 2 }) : undefined),
    [baseInput, performerId],
  );
  const shortResult = React.useMemo(
    () => (short !== undefined ? suggestShort({ ...baseInput, performerId, max: 2, limitSec: short * 60 }) : undefined),
    [baseInput, performerId, short],
  );
  const seriesCards = React.useMemo(
    () =>
      dailySeriesCards({
        library: data.library,
        ledger: data.ledger,
        now: new Date(now),
        dayStartHour: data.dayStartHour,
        reach: { graph: baseInput.graph, progress: baseInput.progress, edges: baseInput.edges },
      }),
    [data, now, baseInput],
  );

  const punishError = usePunishCheck(data, props.punish.check);
  // an open punishment video replaces every other choice, test mode included
  const punished = data.punish?.state.sceneId !== undefined;

  return (
    <div className="skilltree-play">
      <PlayHeader balance={data.ledger.balance} streak={data.streak} testMode={testMode && !punished} locked={punished} onTestMode={setTestMode} />
      <RefreshLine refreshing={props.refreshing} refreshError={props.refreshError} onRetry={() => void reload()} />
      <main className="stp-main">
        <section className="stp-primary" aria-label={punished ? "Punishment" : testMode ? "Test mode" : performerId ? "Suggestions" : "Start"}>
          {!testMode && !punished && <RewardCard data={data} settle={props.settle} draw={props.draw} />}
          {!testMode && !punished && <FailLine data={data} error={punishError} />}
          {punished ? (
            <PunishCard data={data} seriesCards={seriesCards} />
          ) : testMode ? (
            <TestPanel data={data} link={testLink} onChange={onTestChange} />
          ) : performerId === undefined || result === undefined ? (
            <StartView
              data={data}
              baseInput={baseInput}
              short={shortResult}
              onShort={setShort}
              seriesCards={seriesCards}
              reload={reload}
              onPick={choosePerformer}
            />
          ) : (
            <NextView
              data={data}
              performerId={performerId}
              result={result}
              short={shortResult}
              onShort={setShort}
              seriesCards={seriesCards}
              reload={reload}
              onPick={choosePerformer}
            />
          )}
        </section>
        <Sidebar data={data} options={punished ? [] : shortResult ? shortCards(shortResult) : (result?.options ?? [])} />
      </main>
    </div>
  );
}

function PlayHeader(props: { balance: number; streak: Streak; testMode: boolean; locked: boolean; onTestMode: (on: boolean) => void }) {
  const { Link } = router();
  const { streak } = props;
  return (
    <header className="stp-header">
      <div className="stp-brand">
        <span className="stp-brand-icon">
          <TreeIcon />
        </span>
        Skilltree
      </div>
      <nav className="stp-nav" aria-label="Skilltree">
        <span className="stp-nav-item is-active" aria-current="page">
          Play
        </span>
        <Link to={AUTHOR_ROUTE} className="stp-nav-item">
          Tree
        </Link>
      </nav>
      <div className="stp-spacer" />
      <label className={`stp-test-switch${props.testMode ? " is-on" : ""}`} title={props.locked ? "Test mode is closed until you pass your punishment video" : "Test mode: every scene is open, nothing is saved"}>
        <input
          type="checkbox"
          role="switch"
          checked={props.testMode}
          disabled={props.locked}
          aria-checked={props.testMode}
          onChange={(e: ChangeEvent<HTMLInputElement>) => props.onTestMode(e.target.checked)}
        />
        <span className="stp-test-switch-track" aria-hidden="true" />
        Test mode
      </label>
      <GazeStatusChip />
      <SensorStatusChip />
      <CameraMenu />
      <div className={`stp-streak${streak.activeToday ? " is-active" : ""}`} title={streak.activeToday ? "You watched today" : "Watch a clip today to keep the streak"}>
        <span className="stp-dot" aria-hidden="true" />
        {streak.days > 0 ? `Streak · ${plural(streak.days, "day")}` : "No streak yet"}
        {streak.bonus > 1 ? <span className="stp-mono"> {formatFactor(streak.bonus)}</span> : null}
      </div>
      <Balance balance={props.balance} />
    </header>
  );
}

// --- start: pick a performer ------------------------------------------------------

type BaseInput = Omit<Parameters<typeof suggest>[0], "performerId" | "max">;

function StartView(props: {
  data: PlayData;
  baseInput: BaseInput;
  short: ShortResult | undefined;
  onShort: (minutes: number | undefined) => void;
  seriesCards: DailySeriesCard[];
  reload: () => Promise<void>;
  onPick: (id: Id) => void;
}) {
  const { data } = props;
  const { Link } = router();
  const [query, setQuery] = React.useState("");
  const starts = React.useMemo(() => startPerformers(props.baseInput), [props.baseInput]);
  const q = query.trim().toLowerCase();
  const name = (id: Id) => data.graph.performers.get(id)?.name ?? `Performer ${id}`;
  const shown = starts.filter((s) => q === "" || name(s.performerId).toLowerCase().includes(q));
  const gaze = (id: Id) => performerGazeSummary(parseStoredRegions(data.graph.performers.get(id)?.customFields));

  return (
    <>
      <div className="stp-heading-row">
        <h1 className="stp-h1">Who do you start with?</h1>
        <ShortControl limitSec={props.short?.limitSec} onChange={props.onShort} />
      </div>
      <p className="stp-lead">
        Pick a performer. Suggestions follow their scenes in date order; levels you reach count for every performer.
      </p>
      <SeriesSection data={data} cards={props.seriesCards} limitSec={props.short?.limitSec} />
      {props.short && <ShortOptions data={data} short={props.short} seriesCards={props.seriesCards} reload={props.reload} />}
      {starts.length === 0 ? (
        <div className="stp-notice">
          <span>
            There are no entry scenes yet. Give tags <code>st.kind=interest</code>, a topic and level 0 in the{" "}
            <Link to={AUTHOR_ROUTE}>tree</Link> to begin.
          </span>
        </div>
      ) : (
        <>
          <input
            type="search"
            className="stp-search"
            placeholder="Search performers"
            aria-label="Search performers"
            value={query}
            onChange={(e: ChangeEvent<HTMLInputElement>) => setQuery(e.target.value)}
          />
          {shown.length === 0 ? (
            <p className="stp-muted">No performer matches “{query}”.</p>
          ) : (
            <div className="stp-performer-grid">
              {shown.map((s) => (
                <button key={s.performerId} type="button" className="stp-performer-card" onClick={() => props.onPick(s.performerId)}>
                  <span className="stp-performer-head">
                    <PerformerAvatar performerId={s.performerId} name={name(s.performerId)} size={52} />
                    <span className="stp-performer-name">{name(s.performerId)}</span>
                  </span>
                  <span className="stp-chips">
                    {s.topics.map((t) => (
                      <span key={t} className="stp-chip">
                        {topicLabel(t)}
                      </span>
                    ))}
                  </span>
                  <span className="stp-small stp-muted">
                    {plural(s.entryScenes, "entry scene")}
                    {s.firstDate ? ` · from ${s.firstDate}` : ""}
                  </span>
                  <PerformerGaze summary={gaze(s.performerId)} />
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </>
  );
}

/** where the viewer looked in this performer's saved sessions (st.gaze_regions) */
function PerformerGaze(props: { summary: { text: string; title: string } | undefined }) {
  if (!props.summary) return null;
  return (
    <span className="stp-small stp-soft stp-performer-gaze" title={props.summary.title}>
      {props.summary.text}
    </span>
  );
}

// --- what next ---------------------------------------------------------------------

interface NextViewProps {
  data: PlayData;
  performerId: Id;
  result: SuggestionResult;
  /** set while "Short on time" is on: replaces the options and the switch row */
  short: ShortResult | undefined;
  onShort: (minutes: number | undefined) => void;
  seriesCards: DailySeriesCard[];
  reload: () => Promise<void>;
  onPick: (id: Id | undefined) => void;
}

function NextView(props: NextViewProps) {
  const { data, performerId, result, short } = props;
  const name = (id: Id) => data.graph.performers.get(id)?.name ?? `Performer ${id}`;
  // short on time: the reasons a level or a later clip has to wait only matter
  // when the performer has nothing to watch at all
  const showWaits = !short || !short.current;
  const switches = short ? short.switches : result.switches;

  return (
    <>
      <div className="stp-heading-row">
        <h1 className="stp-h1">What next?</h1>
        <span className="stp-pill">with {name(performerId)}</span>
        <button type="button" className="stp-link-btn" onClick={() => props.onPick(undefined)}>
          All performers
        </button>
        <ShortControl limitSec={short?.limitSec} onChange={props.onShort} />
      </div>

      {showWaits && result.blocked && (
        <div className="stp-notice" role="note">
          <span className="stp-notice-icon">
            <LockIcon />
          </span>
          <span>{blockedText(result.blocked)}</span>
        </div>
      )}

      {showWaits && result.chronology && (
        <div className="stp-notice" role="note">
          <span className="stp-notice-icon">
            <LockIcon />
          </span>
          <span>
            {chronologyText(result.chronology, name(result.chronology.performerId), (id) => data.graph.scenes.get(id)?.title || undefined)}
          </span>
        </div>
      )}

      <SeriesSection data={data} cards={props.seriesCards} limitSec={short?.limitSec} />

      {short ? (
        <ShortOptions data={data} short={short} performerName={name(performerId)} seriesCards={props.seriesCards} reload={props.reload} />
      ) : result.options.length === 0 ? (
        <p className="stp-muted">
          Nothing to suggest with {name(performerId)} right now. Switch performer below or open the tree to see what is
          ahead.
        </p>
      ) : (
        <div className="stp-options">
          {result.options.map((o, i) => (
            <SuggestionCard key={`${o.sceneId}-${o.node}`} data={data} option={o} num={i + 1} reload={props.reload} />
          ))}
        </div>
      )}

      {switches.length > 0 && (
        <div className="stp-switch">
          <div className="stp-switch-head">
            <h2 className="stp-h2">Or switch performer</h2>
            <span className="stp-small stp-muted">Ranked by overlap with the topics you are in</span>
          </div>
          <div className="stp-switch-grid">
            {switches.map((s) => (
              <button key={s.performerId} type="button" className="stp-switch-card" onClick={() => props.onPick(s.performerId)}>
                <span className="stp-performer-head">
                  <PerformerAvatar performerId={s.performerId} name={name(s.performerId)} size={40} />
                  <span className="stp-performer-name">{name(s.performerId)}</span>
                </span>
                {s.sharedTopics.length > 0 && (
                  <span className="stp-small stp-muted">Shares {s.sharedTopics.map(topicLabel).join(", ")}</span>
                )}
                <span className="stp-small stp-orange">{short ? `${plural(s.openScenes, "clip")} within ${formatMinutes(short.limitSec)}` : plural(s.openScenes, "open scene")}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

// --- short on time -------------------------------------------------------------------

/** Off / 10 / 20 / 30 min, at the end of the heading row. */
function ShortControl(props: { limitSec: number | undefined; onChange: (minutes: number | undefined) => void }) {
  const current = props.limitSec === undefined ? undefined : props.limitSec / 60;
  return (
    <div className="stp-short" role="group" aria-label="Short on time: only clips that fit into this many minutes">
      <span className="stp-small stp-muted">Short on time</span>
      <div className="stp-short-set">
        {[undefined, ...SHORT_LIMITS].map((m) => (
          <button
            key={m ?? "off"}
            type="button"
            className={`stp-short-btn${m === current ? " is-on" : ""}`}
            aria-pressed={m === current}
            onClick={() => props.onChange(m)}
          >
            {m === undefined ? "Off" : `${m} min`}
          </button>
        ))}
      </div>
    </div>
  );
}

/** the clips on screen, in order: what fits, else the shortest one and a repeat that fits */
function shortCards(short: ShortResult): ShortPick[] {
  return short.picks.length > 0 ? short.picks : [short.repeat, short.shortest].filter((p): p is ShortPick => p !== undefined);
}

function ShortOptions(props: {
  data: PlayData;
  short: ShortResult;
  /** the current performer; none on the start screen */
  performerName?: string;
  seriesCards: DailySeriesCard[];
  reload: () => Promise<void>;
}) {
  const { data, short, performerName } = props;
  const name = (id: Id) => data.graph.performers.get(id)?.name ?? `Performer ${id}`;
  const seriesFits = props.seriesCards.some(
    (c) => c.status.state !== "done-today" && c.affordable && (seriesPlaySec(data, c) ?? Infinity) <= short.limitSec,
  );
  const notice = shortNoticeText(short, performerName, seriesFits);
  const cards = shortCards(short);
  return (
    <>
      {notice && (
        <p className="stp-soft stp-short-note" role="status">
          {notice}
        </p>
      )}
      {cards.length > 0 && (
        <div className="stp-options">
          {cards.map((p, i) => (
            <SuggestionCard
              key={`${p.sceneId}-${p.node}`}
              data={data}
              option={p}
              num={i + 1}
              label={shortPickLabel(p, name)}
              timeNote={loopTimeText(p.playSec, data.graph.scenes.get(p.sceneId)?.durationSec ?? 0)}
              switchTo={
                p.performerId !== undefined ? { id: p.performerId, name: name(p.performerId), from: performerName } : undefined
              }
              reload={props.reload}
            />
          ))}
        </div>
      )}
    </>
  );
}

interface SuggestionCardProps {
  data: PlayData;
  option: Suggestion;
  num: number;
  reload: () => Promise<void>;
  /** badge text instead of the kind's */
  label?: string;
  /** how long it takes when that isn't the file's length */
  timeNote?: string;
  /** another performer's clip: watching it makes them the current performer */
  switchTo?: { id: Id; name: string; from?: string };
}

function SuggestionCard(props: SuggestionCardProps) {
  const { data, option: o } = props;
  const { Link, useHistory } = router();
  const history = useHistory();
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | undefined>(undefined);
  const [thumbOk, setThumbOk] = React.useState(true);

  const scene = data.graph.scenes.get(o.sceneId);
  const node = data.graph.nodes.get(o.node);
  const policy = React.useMemo(() => (scene ? policyForScene(scene, data.policyTags) : undefined), [scene, data.policyTags]);
  const chips = scene && policy ? checkChips(policy, scene.markers) : [];
  const badge = costBadge(o);
  const reasons = reasonsText(o.reasons);
  const cantPay = o.price > data.ledger.balance;

  const rememberPerformer = () => {
    if (props.switchTo) saveCurrentPerformer(props.switchTo.id);
  };
  const sensorOnClick = () => {
    if (wantsSensor(scene, data.policyTags)) connectSensorForClip();
  };

  const payAndWatch = async () => {
    if (!node || busy) return;
    // before the await: the picker needs the click's user activation
    sensorOnClick();
    setBusy(true);
    setError(undefined);
    try {
      await payForNode(data.client, node.tagIds, o.price, new Date().toISOString());
      await props.reload();
      rememberPerformer();
      history.push(watchUrl(o.sceneId, scene, data.policyTags));
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <article className={`stp-card is-${o.kind}`}>
      <div className="stp-thumb">
        {thumbOk ? (
          <img src={stashUrl(`scene/${o.sceneId}/screenshot`)} alt="" loading="lazy" onError={() => setThumbOk(false)} />
        ) : null}
        <span className={`stp-kind is-${o.kind}`}>
          {props.num} · {props.label ?? KIND_LABEL[o.kind]}
        </span>
        {badge && (
          <span className="stp-cost">
            <CoinIcon size={14} strokeWidth={2.4} />
            {badge}
          </span>
        )}
        {scene && <span className="stp-duration stp-mono">{lengthLabel(scene.durationSec)}</span>}
      </div>
      <div className="stp-card-body">
        <div className="stp-card-titles">
          <div className="stp-small stp-mono stp-muted">
            {nodeLabel(o.node)} · {dateLabel(scene?.date)}
          </div>
          <h2 className="stp-card-title">{scene?.title || `Scene ${o.sceneId}`}</h2>
        </div>
        {chips.length > 0 && (
          <div className="stp-chips">
            {chips.map((c) => (
              <span key={c} className="stp-chip">
                {c}
              </span>
            ))}
          </div>
        )}
        {props.switchTo?.from !== undefined && (
          <div className="stp-short-switch">
            <PerformerAvatar performerId={props.switchTo.id} name={props.switchTo.name} size={28} />
            <span>
              Switches from {props.switchTo.from} to <strong>{props.switchTo.name}</strong>
            </span>
          </div>
        )}
        {props.timeNote && <div className="stp-small stp-orange">{props.timeNote}</div>}
        {reasons && <p className="stp-reasons">{reasons}</p>}
        <div className="stp-earns">
          <CoinIcon size={14} strokeWidth={2.4} />
          {earnText(o)}
        </div>
        <div className="stp-grow" />
        {error && (
          <p className="stp-error stp-small" role="alert">
            Could not pay: {error}
          </p>
        )}
        {o.price > 0 ? (
          <button
            type="button"
            className={`stp-btn stp-btn-${o.kind === "earn" ? "gold" : "orange"}`}
            disabled={busy || cantPay || !node}
            onClick={() => void payAndWatch()}
          >
            {busy ? "Paying…" : cantPay ? `Needs ${o.price} stashcoins` : watchButtonLabel(o)}
          </button>
        ) : (
          <Link
            to={watchUrl(o.sceneId, scene, data.policyTags)}
            className={`stp-btn stp-btn-${o.kind === "earn" ? "gold" : "orange"}`}
            onClick={() => {
              sensorOnClick();
              rememberPerformer();
            }}
          >
            {watchButtonLabel(o)}
          </Link>
        )}
      </div>
    </article>
  );
}

// --- daily series --------------------------------------------------------------------

/** how long the next part takes (playSeconds), undefined when unknown */
function seriesPlaySec(data: PlayData, card: DailySeriesCard): number | undefined {
  const scene = card.status.nextPart && data.graph.scenes.get(card.status.nextPart.sceneId);
  return scene ? playSeconds(scene, policyForScene(scene, data.policyTags)) : undefined;
}

/** A time limit never hides a series: a missed day can break its run. Parts over it say so. */
function SeriesSection(props: { data: PlayData; cards: DailySeriesCard[]; limitSec?: number }) {
  if (props.cards.length === 0) return null;
  return (
    <section className="stp-series" aria-labelledby="stp-series-title">
      <h2 className="stp-h2" id="stp-series-title">
        Daily series
      </h2>
      <div className="stp-series-list">
        {props.cards.map((c) => (
          <SeriesCard key={c.series.groupId} data={props.data} card={c} limitSec={props.limitSec} />
        ))}
      </div>
    </section>
  );
}

function SeriesCard(props: { data: PlayData; card: DailySeriesCard; limitSec?: number }) {
  const { data, card } = props;
  const { series, status } = card;
  const { Link } = router();
  const [thumbOk, setThumbOk] = React.useState(true);
  // the countdown ticks every second; other states only need the minute
  const nowMs = useNow(status.state === "due" ? 1000 : 60_000);
  const next = status.nextPart;
  if (!next) return null;
  const scene = data.graph.scenes.get(next.sceneId);
  const view = seriesStateView(series, status, nowMs);
  const playSec = seriesPlaySec(data, card);
  const overLimit = props.limitSec !== undefined && status.state !== "done-today" && (playSec ?? Infinity) > props.limitSec;

  return (
    <article className={`stp-series-card is-${status.state}`}>
      <div className="stp-series-thumb">
        {thumbOk ? (
          <img src={stashUrl(`scene/${next.sceneId}/screenshot`)} alt="" loading="lazy" onError={() => setThumbOk(false)} />
        ) : null}
        {scene && <span className="stp-duration stp-mono">{lengthLabel(scene.durationSec)}</span>}
      </div>
      <div className="stp-series-body">
        <div className="stp-small stp-mono stp-muted">
          {seriesPartLabel(status, series.parts.length)} · {runLabel(status.run)}
        </div>
        <h3 className="stp-card-title">{series.name}</h3>
        {scene?.title ? <div className="stp-small stp-soft stp-series-scene">{scene.title}</div> : null}
        <div className={`stp-series-state stp-tone-${view.tone}`}>
          {view.text}
          {view.countdown !== undefined && (
            <span className="stp-mono stp-series-countdown" title={`Deadline ${status.deadline ?? ""}`}>
              {" "}
              · {view.countdown}
            </span>
          )}
        </div>
        {overLimit && props.limitSec !== undefined && (
          <div className="stp-small stp-soft">
            {playSec === undefined ? "length unknown" : `takes ${formatDuration(playSec)}, longer than ${formatMinutes(props.limitSec)}`}
          </div>
        )}
        {card.spendCost > 0 && (
          <div className="stp-earns">
            <CoinIcon size={14} strokeWidth={2.4} />
            asks you to spend {card.spendCost}
          </div>
        )}
      </div>
      {status.state !== "done-today" && (
        <div className="stp-series-action">
          {card.affordable ? (
            <Link
              to={watchUrl(next.sceneId, scene, data.policyTags)}
              className="stp-btn stp-btn-orange"
              onClick={() => {
                if (wantsSensor(scene, data.policyTags)) connectSensorForClip();
              }}
            >
              Watch
            </Link>
          ) : (
            <button type="button" className="stp-btn stp-btn-orange" disabled>
              Needs {card.spendCost} stashcoins
            </button>
          )}
        </div>
      )}
    </article>
  );
}

// --- sidebar -------------------------------------------------------------------------

function Sidebar(props: { data: PlayData; options: Suggestion[] }) {
  const { data } = props;
  const { Link } = router();
  const rows = React.useMemo(
    // only topics the player has entered, levels up to the reached one + 1
    () => fogDepthRows(data.graph, data.progress, data.visibility, (t) => topicDepth(data.graph, data.progress, t)),
    [data],
  );
  const recent = recentEntries(data.ledger.entries);
  const hintFor = (topic: string) => {
    const nums = props.options
      .map((o, i) => (parseNodeKey(o.node)?.topic === topic ? String(i + 1) : undefined))
      .filter((n) => n !== undefined);
    return nums.length > 0 ? `← ${nums.join(" · ")}` : "";
  };

  return (
    <aside className="stp-side" aria-label="Your progress">
      <div className="stp-panel">
        <div className="stp-panel-head">
          <h2 className="stp-h3">Your depth</h2>
          <Link to={AUTHOR_ROUTE} className="stp-small stp-orange">
            Open tree
          </Link>
        </div>
        {rows.length === 0 ? (
          <p className="stp-muted stp-small">No topics yet.</p>
        ) : (
          rows.map((r) => (
            <div key={r.topic} className="stp-depth-row">
              <div className="stp-depth-head">
                <span>
                  {topicLabel(r.topic)} <span className="stp-muted">· depth {r.depth}</span>
                </span>
                <span className="stp-orange stp-strong">{hintFor(r.topic)}</span>
              </div>
              <div className="stp-segs" style={{ gridTemplateColumns: `repeat(${Math.max(5, r.segments.length)}, minmax(0, 1fr))` }}>
                {r.segments.map((s) => (
                  <div key={s.key} className={`stp-seg is-${s.state}`} title={s.state === "locked" ? "Next level: locked" : `${nodeLabel(s.key)}: ${s.state}`} />
                ))}
              </div>
            </div>
          ))
        )}
        <div className="stp-legend">
          <span><span className="stp-seg-swatch is-complete" />done</span>
          <span><span className="stp-seg-swatch is-open" />open</span>
          <span><span className="stp-seg-swatch is-locked" />locked</span>
        </div>
      </div>

      <div className="stp-panel">
        <h2 className="stp-h3">Recent coins</h2>
        {recent.length === 0 ? (
          <p className="stp-muted stp-small">Nothing yet. Completed clips earn stashcoins.</p>
        ) : (
          <ul className="stp-ledger">
            {recent.map((e, i) => {
              const amount = ledgerAmount(e);
              return (
                <li key={`${e.at}-${i}`}>
                  <span className="stp-ledger-label">{ledgerLabel(e, data.graph.scenes)}</span>
                  <span className={`stp-mono ${amount >= 0 ? "stp-blue" : "stp-orange"}`}>{formatSignedCoins(amount)}</span>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );
}
