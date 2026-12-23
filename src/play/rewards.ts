// Reward videos: clips earned by doing especially well, then free to watch
// for a day without checks and without progress. Pure logic; the writes are
// in rewardStore.ts.
//
// Earning: RUN_LENGTH very good clips in a row (quality ≥ GOOD_QUALITY, no
// missed prompt) earn one voucher; a weaker completed clip resets the run.
//
// Where it lives: a completed clip writes its quality onto the scene in the
// same write as the completion. The reward tag (st.kind=reward) holds a
// checkpoint: the run and the vouchers up to st.reward_since. What is true now
// is always foldRewards(checkpoint, scenes): the completions after the
// checkpoint, replayed in order. So a checkpoint write that fails loses
// nothing, and folding twice (two tabs, a retry) can't count a clip twice.
// A repeat overwrites the scene's latest values; by then its earlier
// completion is behind the checkpoint, and the new one counts by itself.
//
// Earning writes st.reward_since/_run/_earned, drawing st.reward_drawn/_scene/
// _drawn_at/_started_at: vouchers = earned − drawn. The two never overwrite
// each other's keys.

import type { Id, LibraryInput, PerformerInput, SceneInput } from "../core/types.ts";
import { fieldNumber, fieldString, tagKind, type CustomFields, type StashTag } from "../stash/fields.ts";
import { policyForScene } from "./policy.ts";
import { dayStartDate, localDayOf, seriesStatus } from "./series.ts";
import { openClips, type TreeInput } from "./suggest.ts";
import { hasScores } from "./session.ts";
import type { PolicyTagInput, SessionState, WatchPolicy } from "./types.ts";

/** very good clips in a row that earn a voucher */
export const RUN_LENGTH = 3;
/** least quality (sessionQuality) of a very good clip */
export const GOOD_QUALITY = 0.9;
/** a clip played within this many days waits behind those that weren't */
export const RECENT_DAYS = 30;
const DAY_MS = 86_400_000;

// --- tags -----------------------------------------------------------------------

export interface RewardState {
  /** completions up to here are counted in run and earned (ISO); unset: counting hasn't started */
  since?: string;
  /** very good clips in a row, 0..RUN_LENGTH − 1 */
  run: number;
  /** vouchers earned / drawn so far, both only ever grow */
  earned: number;
  drawn: number;
  /** the clip drawn last */
  sceneId?: Id;
  drawnAt?: string;
  /** when it was first played */
  startedAt?: string;
}

/** a tag with st.kind=reward: scenes with it are the pool */
export interface RewardTagInput {
  id: Id;
  name: string;
  /** st.reward_exclude: clips with one of these tags are never a reward */
  excludeTagIds: Id[];
  state: RewardState;
}

const count = (v: unknown): number => Math.max(0, Math.floor(fieldNumber(v) ?? 0));

export function parseRewardState(customFields: CustomFields | null | undefined): RewardState {
  const f = customFields ?? {};
  const out: RewardState = {
    run: Math.min(RUN_LENGTH - 1, count(f["st.reward_run"])),
    earned: count(f["st.reward_earned"]),
    drawn: count(f["st.reward_drawn"]),
  };
  const since = fieldString(f["st.reward_since"]);
  if (since !== undefined && Number.isFinite(Date.parse(since))) out.since = since;
  const sceneId = fieldString(f["st.reward_scene"]);
  if (sceneId !== undefined) out.sceneId = sceneId;
  const drawnAt = fieldString(f["st.reward_drawn_at"]);
  if (drawnAt !== undefined) out.drawnAt = drawnAt;
  const startedAt = fieldString(f["st.reward_started_at"]);
  if (startedAt !== undefined) out.startedAt = startedAt;
  return out;
}

/** The reward tags among tags with any st.kind. */
export function parseRewardTags(tags: readonly StashTag[]): RewardTagInput[] {
  return tags
    .filter((t) => tagKind(t) === "reward")
    .map((t) => ({
      id: t.id,
      name: t.name,
      excludeTagIds: [...new Set((fieldString(t.custom_fields?.["st.reward_exclude"]) ?? "").split(/[,\s]+/).filter(Boolean))],
      state: parseRewardState(t.custom_fields),
    }));
}

/**
 * The tag that holds the state: with several reward tags the one where
 * counting has started, so adding another tag doesn't start over; then the
 * lowest id.
 */
export function rewardHome(tags: readonly RewardTagInput[]): RewardTagInput | undefined {
  return [...tags].sort(
    (a, b) => Number(b.state.since !== undefined) - Number(a.state.since !== undefined) || Number(a.id) - Number(b.id),
  )[0];
}

// --- earning --------------------------------------------------------------------

/**
 * What a completed clip stores as st.quality. "unscored" for exposure loops
 * (they are for listening on the side) and for clips where no rule could be
 * judged, e.g. a track clip without a sensor: neither counts nor resets.
 * Rounded down, so nothing is rounded up over the limit.
 */
export function storedQuality(state: SessionState, policy: WatchPolicy, quality: number): number | "unscored" {
  if (policy.rules.includes("exposure") || !hasScores(state, policy)) return "unscored";
  return Math.floor(quality * 1000 + 1e-6) / 1000;
}

export function isVeryGood(quality: number, missedPrompts: number): boolean {
  return quality >= GOOD_QUALITY && missedPrompts === 0;
}

/** what one completed clip did to the run */
export interface RewardStep {
  sceneId: Id;
  completedAt: string;
  quality: number;
  missedPrompts: number;
  /** the run before and after it */
  before: number;
  run: number;
  voucher: boolean;
}

type Completion = Pick<SceneInput, "id" | "completedAt" | "quality" | "missedPrompts">;

/**
 * The checkpoint brought up to date with the completions after it, oldest
 * first. The same input gives the same result, and folding the result again
 * changes nothing. Without a checkpoint nothing counts.
 */
export function foldRewards(state: RewardState, scenes: Iterable<Completion>): { state: RewardState; steps: RewardStep[] } {
  const since = state.since === undefined ? Number.NaN : Date.parse(state.since);
  if (!Number.isFinite(since)) return { state, steps: [] };
  const todo: { s: Completion; at: number }[] = [];
  const seen = new Set<Id>();
  for (const s of scenes) {
    if (s.quality === undefined || s.completedAt === undefined || seen.has(s.id)) continue;
    const at = Date.parse(s.completedAt);
    if (!(at > since)) continue;
    seen.add(s.id);
    todo.push({ s, at });
  }
  if (todo.length === 0) return { state, steps: [] };
  todo.sort((a, b) => a.at - b.at || (a.s.id < b.s.id ? -1 : 1));
  const out = { ...state };
  const steps: RewardStep[] = [];
  for (const { s } of todo) {
    const before = out.run;
    const missedPrompts = s.missedPrompts ?? 0;
    let voucher = false;
    if (isVeryGood(s.quality!, missedPrompts)) {
      out.run += 1;
      if (out.run >= RUN_LENGTH) {
        voucher = true;
        out.earned += 1;
        out.run = 0;
      }
    } else out.run = 0;
    out.since = s.completedAt!;
    steps.push({ sceneId: s.id, completedAt: s.completedAt!, quality: s.quality!, missedPrompts, before, run: out.run, voucher });
  }
  return { state: out, steps };
}

export function vouchers(state: RewardState): number {
  return Math.max(0, state.earned - state.drawn);
}

// --- the drawn reward -------------------------------------------------------------

export type RewardStatus =
  /** nothing drawn, or the last one's day is over */
  | { status: "none" }
  /** drawn and not played yet; doesn't expire */
  | { status: "waiting"; sceneId: Id }
  /** may be watched any number of times until `until` */
  | { status: "open"; sceneId: Id; until: Date };

/** When a reward first played at `at` closes: the next day boundary. */
export function rewardUntil(at: Date, dayStartHour?: number): Date {
  return dayStartDate((localDayOf(at, dayStartHour) ?? 0) + 1, dayStartHour);
}

export function rewardStatus(state: RewardState, now: Date, dayStartHour?: number): RewardStatus {
  if (state.sceneId === undefined) return { status: "none" };
  const started = state.startedAt === undefined ? undefined : new Date(state.startedAt);
  if (!started || !Number.isFinite(started.getTime())) return { status: "waiting", sceneId: state.sceneId };
  const until = rewardUntil(started, dayStartHour);
  return now < until ? { status: "open", sceneId: state.sceneId, until } : { status: "none" };
}

/**
 * May the reward play on? Until the boundary always; after it only the
 * viewing that began before it, until the clip has ended.
 */
export function rewardMayPlay(until: Date, now: Date, ended: boolean): boolean {
  return now < until || !ended;
}

// --- drawing ----------------------------------------------------------------------

/** Scenes with a reward tag that the library doesn't have: no level, no series. */
export interface OutsideScenes {
  scenes: SceneInput[];
  /** performers the library may not know either */
  performers: PerformerInput[];
}

export interface PoolInput extends TreeInput {
  outside?: OutsideScenes;
  now: Date;
  policyTags: PolicyTagInput[];
}

export interface DrawInput extends PoolInput {
  tags: readonly RewardTagInput[];
  state: RewardState;
}

/** a clip that can be drawn, with its duplicates' dates folded in */
export interface PoolClip {
  scene: SceneInput;
  /** last drawn as a reward, or played recently (ms); undefined goes first */
  last?: number;
}

export interface RewardPool {
  clips: PoolClip[];
  /** clips with a reward tag, duplicates counted once */
  tagged: number;
  /** of those: left out by an excluded tag or as a loop */
  excluded: number;
}

/** The library with the reward scenes outside the tree added; not for levels, only to look clips up. */
export function withOutside(library: LibraryInput, outside: OutsideScenes | undefined): LibraryInput {
  if (!outside || outside.scenes.length === 0) return library;
  const scenes = new Set(library.scenes.map((s) => s.id));
  const performers = new Set(library.performers.map((p) => p.id));
  return {
    ...library,
    scenes: [...library.scenes, ...outside.scenes.filter((s) => !scenes.has(s.id))],
    performers: [...library.performers, ...outside.performers.filter((p) => !performers.has(p.id))],
  };
}

/**
 * Same title and same performers (or none on either): one clip. A scene
 * without a title is never a duplicate, whatever else it shares.
 */
export function duplicateKey(s: Pick<SceneInput, "id" | "title" | "performerIds">): string {
  const title = s.title.trim().toLowerCase().replace(/\s+/g, " ");
  return title === "" ? `#${s.id}` : `${title}|${[...s.performerIds].sort().join(",")}`;
}

const ms = (iso: string | undefined): number => (iso === undefined ? Number.NEGATIVE_INFINITY : Date.parse(iso) || Number.NEGATIVE_INFINITY);

function isLoop(s: SceneInput, policyTags: PolicyTagInput[]): boolean {
  return policyForScene(s, policyTags).rules.includes("exposure");
}

/** a clip with a pool tag that is open to the viewer, and its duplicates (itself included) */
export interface TaggedClip {
  scene: SceneInput;
  group: SceneInput[];
}

/**
 * The clips of a pool (reward or punishment tag) that may be drawn now. A clip must be open to the viewer by the
 * suggestions' own requirements (openClips: levels, triggers, daily series, not
 * the performers' date order), unless the pool takes any level. An excluded tag on one
 * duplicate excludes them all. Loops are never drawn.
 *
 * A scene outside the tree has no level to reach, so it is open, except
 * when a copy of it in the tree isn't, or when one of its tags has broken
 * st.* fields: then its level is unknown, not absent.
 */
export function taggedClips(
  input: PoolInput,
  opts: {
    tagIds: ReadonlySet<Id>;
    excludedTagIds?: ReadonlySet<Id>;
    fits?: (scene: SceneInput) => boolean;
    /** the tag alone is enough: levels, triggers and series don't matter */
    anyLevel?: boolean;
  },
): { clips: TaggedClip[]; tagged: number; excluded: number } {
  const library = withOutside(input.library, input.outside);
  const groups = new Map<string, SceneInput[]>();
  for (const s of library.scenes) {
    const key = duplicateKey(s);
    const g = groups.get(key);
    if (g) g.push(s);
    else groups.set(key, [s]);
  }
  const open = opts.anyLevel ? undefined : openClips(input);
  const known = new Set(input.library.scenes.map((s) => s.id));
  const broken = new Set(input.library.malformed.flatMap((m) => ("tagId" in m ? [m.tagId] : [])));
  const out = { clips: [] as TaggedClip[], tagged: 0, excluded: 0 };
  for (const group of groups.values()) {
    const tagged = group.filter((s) => s.tagIds.some((t) => opts.tagIds.has(t)));
    if (tagged.length === 0) continue;
    out.tagged++;
    const allowed = tagged.filter((s) => !isLoop(s, input.policyTags) && (opts.fits?.(s) ?? true));
    if (allowed.length === 0 || group.some((s) => s.tagIds.some((t) => opts.excludedTagIds?.has(t)))) {
      out.excluded++;
      continue;
    }
    if (!open) {
      out.clips.push({ scene: allowed[0], group });
      continue;
    }
    const inTree = group.filter((s) => known.has(s.id));
    const outsideOpen = inTree.length === 0 || inTree.some((s) => open.has(s.id));
    const scene = allowed.find((s) => (known.has(s.id) ? open.has(s.id) : outsideOpen && !s.tagIds.some((t) => broken.has(t))));
    if (scene) out.clips.push({ scene, group });
  }
  return out;
}

/** The reward clips that may be drawn now; an empty pool keeps the voucher. */
export function rewardPool(input: DrawInput): RewardPool {
  const { state, now } = input;
  const recentFrom = now.getTime() - RECENT_DAYS * DAY_MS;
  const pool = taggedClips(input, {
    tagIds: new Set(input.tags.map((t) => t.id)),
    excludedTagIds: new Set(input.tags.flatMap((t) => t.excludeTagIds)),
  });
  const clips = pool.clips.map(({ scene, group }): PoolClip => {
    let last = Number.NEGATIVE_INFINITY;
    for (const s of group) {
      // the tag knows the last draw even when the scene's own write failed
      last = Math.max(last, ms(s.rewardedAt), s.id === state.sceneId ? ms(state.drawnAt) : Number.NEGATIVE_INFINITY);
      const played = Math.max(ms(s.completedAt), ms(s.lastPlayedAt));
      if (played >= recentFrom) last = Math.max(last, played);
    }
    return Number.isFinite(last) ? { scene, last } : { scene };
  });
  return { ...pool, clips };
}

/**
 * The clips whose turn it is: those never drawn (and not played lately); when
 * there are none, the quarter that has waited longest, at least three, so it
 * stays a draw.
 */
export function nextInTurn(clips: readonly PoolClip[]): PoolClip[] {
  const never = clips.filter((c) => c.last === undefined);
  if (never.length > 0) return never;
  const byAge = [...clips].sort((a, b) => a.last! - b.last!);
  return byAge.slice(0, Math.max(3, Math.ceil(byAge.length / 4)));
}

export const WEIGHT = { series: 8, favorite: 4, played: 2, other: 1 } as const;

/** performers of the daily series the viewer is in the middle of */
function seriesPerformers(library: LibraryInput, now: Date, dayStartHour?: number): Set<Id> {
  const scenes = new Map(library.scenes.map((s) => [s.id, s]));
  const out = new Set<Id>();
  for (const series of library.series) {
    const st = seriesStatus(series, scenes, now, dayStartHour);
    if (st.run === 0 || st.state === "finished") continue;
    for (const p of series.parts) for (const id of scenes.get(p.sceneId)?.performerIds ?? []) out.add(id);
  }
  return out;
}

/** How likely each performer's clips are drawn: series, then favorite, then played before. */
export function performerWeights(library: LibraryInput, now: Date, dayStartHour?: number): (scene: SceneInput) => number {
  const inSeries = seriesPerformers(library, now, dayStartHour);
  const favorites = new Set(library.performers.filter((p) => p.favorite).map((p) => p.id));
  const played = new Set<Id>();
  for (const s of library.scenes) if (s.completedAt || s.lastPlayedAt) for (const p of s.performerIds) played.add(p);
  const weight = (p: Id) =>
    inSeries.has(p) ? WEIGHT.series : favorites.has(p) ? WEIGHT.favorite : played.has(p) ? WEIGHT.played : WEIGHT.other;
  return (scene) => Math.max(WEIGHT.other, ...scene.performerIds.map(weight));
}

/** Draws one clip, or undefined when none qualifies. `random` gives 0 ≤ x < 1. */
export function drawClip(input: DrawInput, random: () => number = Math.random): SceneInput | undefined {
  const turn = nextInTurn(rewardPool(input).clips);
  if (turn.length === 0) return undefined;
  const weightOf = performerWeights(withOutside(input.library, input.outside), input.now, input.dayStartHour);
  const weights = turn.map((c) => weightOf(c.scene));
  let x = random() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < turn.length; i++) {
    x -= weights[i];
    if (x < 0) return turn[i].scene;
  }
  return turn[turn.length - 1].scene;
}
