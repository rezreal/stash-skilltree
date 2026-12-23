// Loads what the play screens need (library + policy tags) and derives graph,
// progress, fog, ledger, streak and trigger edges from it. The last load is
// cached for the page's lifetime, so moving between the choice screen and the
// player doesn't reload the library; writes call reload() to refresh it.
// Daily series statuses depend on the clock, so the screens derive them.
import type { Graph, LibraryInput, NodeKey, Progress, SceneInput, Visibility } from "../core/types.ts";
import type { TriggerEdge } from "../core/triggers.ts";
import { buildGraph, computeProgress, computeVisibility, triggerEdges } from "../core/index.ts";
import { createClient, type StashClient } from "../stash/client.ts";
import { loadLibrary, loadTaggedScenes } from "../stash/load.ts";
import { loadSceneById } from "../stash/testSearch.ts";
import {
  computeLedger,
  computeStreak,
  drawClip,
  drawPunishment,
  drawReward,
  foldFails,
  foldRewards,
  loadPlayTags,
  markFailed,
  normalizeDayStartHour,
  passPunishment,
  punishHome,
  redrawPunishment,
  rewardHome,
  settlePunishments,
  settleRewards,
  startReward,
  withOutside,
  type OutsideScenes,
  type PunishState,
  type PunishTagInput,
  type RewardState,
  type RewardStep,
  type RewardTagInput,
} from "../play/index.ts";
import type { Ledger, PolicyTagInput, SessionCommit, Streak } from "../play/types.ts";
import { usePluginSettings } from "../ui/pluginApi.ts";

interface Raw {
  library: LibraryInput;
  policyTags: PolicyTagInput[];
  rewardTags: RewardTagInput[];
  punishTags: PunishTagInput[];
  /** reward and punishment scenes that aren't in the library */
  outside: OutsideScenes;
  loadedAt: number;
}

/** Reward videos (src/play/rewards.ts); only there when a tag has st.kind=reward. */
export interface RewardData {
  tags: RewardTagInput[];
  /** reward scenes outside the tree; not part of the library, so nothing else sees them */
  outside: OutsideScenes;
  /** the tag holding the state */
  tagId: string;
  /** the stored state with every completion loaded so far counted in */
  state: RewardState;
  /** the tag doesn't have that yet (counting hasn't started, or a write failed) */
  unsettled: boolean;
}

/** Punishment videos (src/play/punishments.ts); only there when a tag has st.kind=punishment. */
export interface PunishData {
  tags: PunishTagInput[];
  outside: OutsideScenes;
  tagId: string;
  /** failed clips in a row that draw one */
  after: number;
  /** the stored state with every attempt loaded so far counted in; sceneId: the open punishment */
  state: PunishState;
}

export interface PlayData {
  client: StashClient;
  library: LibraryInput;
  policyTags: PolicyTagInput[];
  rewards?: RewardData;
  punish?: PunishData;
  graph: Graph;
  progress: Progress;
  visibility: Map<NodeKey, Visibility>;
  ledger: Ledger;
  streak: Streak;
  edges: TriggerEdge[];
  /** seconds without input before fallback attention counts as away */
  idleSec: number;
  /** plugin setting dailyEarnCap: most coins earned per day, if set */
  dailyEarnCap?: number;
  /** plugin setting dayStartHour (0–23, default 4): when a new day begins */
  dayStartHour: number;
}

export type PlayDataState =
  | { status: "loading"; message: string }
  | { status: "error"; error: string }
  | { status: "ready"; data: PlayData; refreshing?: string; refreshError?: string };

export const DEFAULT_IDLE_SEC = 120;

let cache: Raw | undefined;
let sharedClient: StashClient | undefined;

function client(): StashClient {
  if (!sharedClient) sharedClient = createClient();
  return sharedClient;
}

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

type RawState =
  | { status: "loading"; message: string }
  | { status: "error"; error: string }
  | { status: "ready"; raw: Raw; refreshing?: string; refreshError?: string };

async function loadRaw(onProgress: (msg: string) => void): Promise<Raw> {
  const c = client();
  const tagged = async () => {
    const tags = await loadPlayTags(c);
    return { ...tags, found: await loadTaggedScenes(c, [...tags.rewardTags, ...tags.punishTags].map((t) => t.id)) };
  };
  const [library, { found, ...tags }] = await Promise.all([loadLibrary(c, { onProgress }), tagged()]);
  const known = new Set(library.scenes.map((s) => s.id));
  const outside = { ...found, scenes: found.scenes.filter((s) => !known.has(s.id)) };
  return { library, ...tags, outside, loadedAt: Date.now() };
}

const allScenes = (raw: Raw): SceneInput[] => withOutside(raw.library, raw.outside).scenes;

function rewardData(raw: Raw): RewardData | undefined {
  const home = rewardHome(raw.rewardTags);
  if (!home) return undefined;
  const { state } = foldRewards(home.state, allScenes(raw));
  return { tags: raw.rewardTags, outside: raw.outside, tagId: home.id, state, unsettled: state.since === undefined || state !== home.state };
}

function punishData(raw: Raw): PunishData | undefined {
  const home = punishHome(raw.punishTags);
  return home && { tags: raw.punishTags, outside: raw.outside, tagId: home.id, after: home.after, state: foldFails(home.state, allScenes(raw)) };
}

/** the scenes with a commit in them, in case the reload after it failed */
function withCommit(scenes: SceneInput[], c: SessionCommit): SceneInput[] {
  return scenes.map((s) => {
    if (s.id !== c.sceneId) return s;
    const out: SceneInput = { ...s, completedAt: c.completedAt, completions: c.completions, missedPrompts: c.missedPrompts };
    if (typeof c.quality === "number") out.quality = c.quality;
    else delete out.quality;
    return out;
  });
}

export interface PlayActions {
  reload: () => Promise<void>;
  /**
   * Brings the reward tag up to date. After a clip: with its commit, giving
   * what that clip did to the run. Without a reward tag nothing happens.
   */
  settle: (commit?: SessionCommit) => Promise<RewardStep | undefined>;
  /** draws the clip of a voucher; false when none qualifies */
  draw: (data: PlayData) => Promise<boolean>;
  /** the reward is about to play: until when, or undefined when it isn't open (any more) */
  start: (sceneId: string) => Promise<Date | undefined>;
  punish: PunishActions;
}

/** Each gives the state that is stored now; undefined without a punishment tag. */
export interface PunishActions {
  /** reads the tag again, counts what is new and draws when it is due */
  check: (data: PlayData) => Promise<PunishState | undefined>;
  /** a rule ended an attempt at a normal clip */
  fail: (data: PlayData, sceneId: string) => Promise<PunishState | undefined>;
  /** the open punishment was passed */
  pass: (sceneId: string) => Promise<PunishState | undefined>;
  /** the open punishment doesn't play: draws another one, or lifts it */
  redraw: (data: PlayData, sceneId: string) => Promise<PunishState | undefined>;
}

export function usePlayData(): { state: PlayDataState } & PlayActions {
  const settings = usePluginSettings();
  const defaultNeed = typeof settings.defaultNeed === "number" && settings.defaultNeed > 0 ? settings.defaultNeed : undefined;
  const idleSec = typeof settings.idleSec === "number" && settings.idleSec > 0 ? settings.idleSec : DEFAULT_IDLE_SEC;
  const dailyEarnCap =
    typeof settings.dailyEarnCap === "number" && settings.dailyEarnCap > 0 ? settings.dailyEarnCap : undefined;
  const dayStartHour = normalizeDayStartHour(settings.dayStartHour);

  const [rawState, setRawState] = React.useState<RawState>(() =>
    cache ? { status: "ready", raw: cache } : { status: "loading", message: "Loading library…" },
  );
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const reload = React.useCallback(async () => {
    const progress = (message: string) => {
      if (!mounted.current) return;
      setRawState((prev) =>
        prev.status === "ready" ? { status: "ready", raw: prev.raw, refreshing: message } : { status: "loading", message },
      );
    };
    progress("Loading library…");
    try {
      const raw = await loadRaw(progress);
      cache = raw;
      if (mounted.current) setRawState({ status: "ready", raw });
    } catch (err) {
      if (!mounted.current) return;
      setRawState((prev) =>
        prev.status === "ready"
          ? { status: "ready", raw: prev.raw, refreshError: errorText(err) }
          : { status: "error", error: errorText(err) },
      );
    }
  }, []);

  React.useEffect(() => {
    if (!cache) void reload();
  }, [reload]);

  /** a reward write went through: the cache follows without loading the library again */
  const storeRewards = React.useCallback((tagId: string, state: RewardState) => {
    if (!cache) return;
    const raw = { ...cache, rewardTags: cache.rewardTags.map((t) => (t.id === tagId ? { ...t, state } : t)) };
    cache = raw;
    if (mounted.current) setRawState((prev) => (prev.status === "ready" ? { ...prev, raw } : prev));
  }, []);
  const settle = React.useCallback(
    async (commit?: SessionCommit) => {
      const home = cache && rewardHome(cache.rewardTags);
      if (!cache || !home) return undefined;
      const scenes = commit ? withCommit(allScenes(cache), commit) : allScenes(cache);
      // a tag that hasn't counted yet starts with this clip, or now
      const startAt = commit ? new Date(Date.parse(commit.completedAt) - 1).toISOString() : new Date().toISOString();
      const { state, steps } = await settleRewards(client(), home.id, scenes, startAt);
      storeRewards(home.id, state);
      return commit && steps.find((s) => s.sceneId === commit.sceneId && s.completedAt === commit.completedAt);
    },
    [storeRewards],
  );
  const draw = React.useCallback(
    async (data: PlayData) => {
      const { rewards } = data;
      if (!rewards) return false;
      const now = new Date();
      const result = await drawReward(client(), rewards.tagId, {
        scenes: withOutside(data.library, rewards.outside).scenes,
        now,
        dayStartHour,
        pick: (state) => drawClip({ ...data, outside: rewards.outside, tags: rewards.tags, state, now }),
      });
      storeRewards(rewards.tagId, result.state);
      return result.status !== "empty";
    },
    [storeRewards, dayStartHour],
  );
  const start = React.useCallback(
    async (sceneId: string) => {
      const home = cache && rewardHome(cache.rewardTags);
      if (!home) return undefined;
      const result = await startReward(client(), home.id, sceneId, new Date(), dayStartHour);
      storeRewards(home.id, result.state);
      return result.status === "open" ? result.until : undefined;
    },
    [storeRewards, dayStartHour],
  );

  const punish = React.useMemo<PunishActions>(() => {
    const store = (tagId: string, state: PunishState): PunishState => {
      if (cache) {
        const raw = { ...cache, punishTags: cache.punishTags.map((t) => (t.id === tagId ? { ...t, state } : t)) };
        cache = raw;
        if (mounted.current) setRawState((prev) => (prev.status === "ready" ? { ...prev, raw } : prev));
      }
      return state;
    };
    const home = () => cache && punishHome(cache.punishTags);
    // the pool is the library's as last loaded; the state is always read fresh
    const picker = (data: PlayData, now: Date) => (not?: string) =>
      data.punish && drawPunishment({ ...data, outside: data.punish.outside, tags: data.punish.tags, now }, not);
    const check = async (data: PlayData, startAt = new Date().toISOString()) => {
      const tag = home();
      if (!tag || !cache) return undefined;
      const now = new Date();
      const state = await settlePunishments(client(), tag.id, {
        scenes: allScenes(cache),
        startAt,
        now,
        pick: picker(data, now),
        exists: async (id) => (await loadSceneById(client(), id)) !== undefined,
      });
      return store(tag.id, state);
    };
    return {
      check: (data) => check(data),
      fail: async (data, sceneId) => {
        if (!home()) return undefined;
        const now = new Date();
        const at = now.toISOString();
        await markFailed(client(), sceneId, at);
        const mark = (scenes: SceneInput[]) => scenes.map((s) => (s.id === sceneId ? { ...s, failedAt: at } : s));
        if (cache) {
          cache = {
            ...cache,
            library: { ...cache.library, scenes: mark(cache.library.scenes) },
            outside: { ...cache.outside, scenes: mark(cache.outside.scenes) },
          };
        }
        // a tag that hasn't counted yet starts with this clip
        return check(data, new Date(now.getTime() - 1).toISOString());
      },
      pass: async (sceneId) => {
        const tag = home();
        return tag && store(tag.id, await passPunishment(client(), tag.id, sceneId, new Date()));
      },
      redraw: async (data, sceneId) => {
        const tag = home();
        const now = new Date();
        return tag && store(tag.id, await redrawPunishment(client(), tag.id, sceneId, picker(data, now), now));
      },
    };
  }, []);

  const raw = rawState.status === "ready" ? rawState.raw : undefined;
  const data = React.useMemo<PlayData | undefined>(() => {
    if (!raw) return undefined;
    const graph = buildGraph(raw.library, { defaultNeed });
    const progress = computeProgress(graph);
    return {
      client: client(),
      library: raw.library,
      policyTags: raw.policyTags,
      rewards: rewardData(raw),
      punish: punishData(raw),
      graph,
      progress,
      visibility: computeVisibility(graph, progress),
      ledger: computeLedger(raw.library),
      streak: computeStreak(raw.library, new Date(raw.loadedAt), { dayStartHour }),
      edges: triggerEdges(raw.library),
      idleSec,
      dailyEarnCap,
      dayStartHour,
    };
  }, [raw, defaultNeed, idleSec, dailyEarnCap, dayStartHour]);

  let state: PlayDataState;
  if (rawState.status === "ready" && data) {
    state = { status: "ready", data, refreshing: rawState.refreshing, refreshError: rawState.refreshError };
  } else if (rawState.status === "error") {
    state = rawState;
  } else {
    state = { status: "loading", message: rawState.status === "loading" ? rawState.message : "Loading…" };
  }
  return { state, reload, settle, draw, start, punish };
}
