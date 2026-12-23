// Punishment videos: the counterpart of reward videos. Failing too often in a
// row draws a clip that has to be passed before Skilltree starts anything
// else. Pure logic; the writes are in punishStore.ts.
//
// A fail is an attempt that a rule ended: stopped early because it couldn't
// pass any more, away for too long, below a threshold at the end, a declined
// spend prompt. Stopping a clip is never a fail, so it always stays free.
//
// Where it lives, like the rewards: a failed attempt writes st.failed_at onto
// its scene, a completion st.completed_at and st.quality. The punishment tag
// (st.kind=punishment) holds a checkpoint, the fails in a row up to
// st.punish_since, and foldFails replays what came after. The clip that has
// to be passed is st.punish_scene; while it is there nothing is counted.

import type { Id, SceneInput } from "../core/types.ts";
import { fieldNumber, fieldString, tagKind, type CustomFields, type StashTag } from "../stash/fields.ts";
import { nextInTurn, taggedClips, type PoolClip, type PoolInput } from "./rewards.ts";
import type { AbortReason, WatchPolicy } from "./types.ts";

/** failed clips in a row that draw a punishment, unless st.punish_after says otherwise */
export const DEFAULT_FAILS = 3;
export const MAX_FAILS = 10;

export interface PunishState {
  /** clips up to here are counted (ISO); unset: counting hasn't started */
  since?: string;
  /** failed clips in a row */
  fails: number;
  /** the clip that has to be passed; unset: no punishment open */
  sceneId?: Id;
  drawnAt?: string;
}

/** a tag with st.kind=punishment: scenes with it are the pool */
export interface PunishTagInput {
  id: Id;
  name: string;
  /** st.punish_after: failed clips in a row that draw one */
  after: number;
  state: PunishState;
}

const count = (v: unknown): number => Math.max(0, Math.floor(fieldNumber(v) ?? 0));
const isDate = (v: string | undefined): v is string => v !== undefined && Number.isFinite(Date.parse(v));

export function parsePunishState(customFields: CustomFields | null | undefined): PunishState {
  const f = customFields ?? {};
  const out: PunishState = { fails: count(f["st.punish_fails"]) };
  const since = fieldString(f["st.punish_since"]);
  if (isDate(since)) out.since = since;
  const sceneId = fieldString(f["st.punish_scene"]);
  if (sceneId !== undefined) out.sceneId = sceneId;
  const drawnAt = fieldString(f["st.punish_drawn_at"]);
  if (drawnAt !== undefined) out.drawnAt = drawnAt;
  return out;
}

export function parsePunishAfter(customFields: CustomFields | null | undefined): number {
  const n = fieldNumber(customFields?.["st.punish_after"]);
  return n === undefined || n < 1 ? DEFAULT_FAILS : Math.min(MAX_FAILS, Math.floor(n));
}

/** The punishment tags among tags with any st.kind. */
export function parsePunishTags(tags: readonly StashTag[]): PunishTagInput[] {
  return tags
    .filter((t) => tagKind(t) === "punishment")
    .map((t) => ({ id: t.id, name: t.name, after: parsePunishAfter(t.custom_fields), state: parsePunishState(t.custom_fields) }));
}

/** The tag that holds the state: one with an open punishment, then one that has started counting, then the lowest id. */
export function punishHome(tags: readonly PunishTagInput[]): PunishTagInput | undefined {
  const rank = (t: PunishTagInput) => (t.state.sceneId !== undefined ? 0 : t.state.since !== undefined ? 1 : 2);
  return [...tags].sort((a, b) => rank(a) - rank(b) || Number(a.id) - Number(b.id))[0];
}

// --- counting ---------------------------------------------------------------------

const FAILS: Readonly<Record<AbortReason, boolean>> = {
  "inattention-timeout": true,
  "attention-below-threshold": true,
  "prompts-below-threshold": true,
  "track-below-threshold": true,
  "spend-declined": true,
  // stopping must stay free; a loop that is too short only needs more minutes
  user: false,
  "exposure-below-minimum": false,
  error: false,
};

/**
 * Whether an ended attempt is a fail. Loops never are, and neither is an
 * attempt during which the required camera went away: that wasn't the viewer.
 */
export function countsAsFail(reason: AbortReason | undefined, opts: { loop: boolean; cameraLost: boolean }): boolean {
  return reason !== undefined && FAILS[reason] && !opts.loop && !opts.cameraLost;
}

type Attempt = Pick<SceneInput, "id" | "completedAt" | "quality" | "failedAt">;

/**
 * The checkpoint brought up to date with what came after it, oldest first: a
 * fail adds one, a passed clip starts over. Loops and clips where nothing could
 * be judged (no quality) do neither. Folding the result again changes nothing.
 * While a punishment is open nothing counts.
 */
export function foldFails(state: PunishState, scenes: Iterable<Attempt>): PunishState {
  if (state.since === undefined || state.sceneId !== undefined) return state;
  const since = Date.parse(state.since);
  const events = new Map<string, { at: number; iso: string; failed: boolean }>();
  for (const s of scenes) {
    const add = (iso: string | undefined, failed: boolean) => {
      if (isDate(iso) && Date.parse(iso) > since) events.set(`${s.id} ${failed}`, { at: Date.parse(iso), iso, failed });
    };
    add(s.failedAt, true);
    if (s.quality !== undefined) add(s.completedAt, false);
  }
  if (events.size === 0) return state;
  const out = { ...state };
  for (const e of [...events.values()].sort((a, b) => a.at - b.at || Number(a.failed) - Number(b.failed))) {
    out.fails = e.failed ? out.fails + 1 : 0;
    out.since = e.iso;
  }
  return out;
}

// --- drawing ----------------------------------------------------------------------

export interface PunishDrawInput extends PoolInput {
  tags: readonly PunishTagInput[];
}

/** Can be passed by anyone at any time: a known length, and no coins asked for. */
const passable = (s: SceneInput): boolean => s.durationSec > 0 && !s.markers.some((m) => m.check === "spend");

export interface PunishPool {
  clips: PoolClip[];
  tagged: number;
  excluded: number;
}

/**
 * The clips that may be drawn: every one with the tag, whether or not its level
 * is open or it is in the tree at all. Only loops, clips with spend prompts and
 * clips without a video stay out.
 */
export function punishPool(input: PunishDrawInput): PunishPool {
  const pool = taggedClips(input, { tagIds: new Set(input.tags.map((t) => t.id)), fits: passable, anyLevel: true });
  const clips = pool.clips.map(({ scene, group }): PoolClip => {
    const last = Math.max(...group.map((s) => (isDate(s.punishedAt) ? Date.parse(s.punishedAt) : Number.NEGATIVE_INFINITY)));
    return Number.isFinite(last) ? { scene, last } : { scene };
  });
  return { ...pool, clips };
}

/** Draws one clip, those never drawn first; undefined when none qualifies. `not`: a clip that doesn't play. */
export function drawPunishment(input: PunishDrawInput, not?: Id, random: () => number = Math.random): SceneInput | undefined {
  const turn = nextInTurn(punishPool(input).clips.filter((c) => c.scene.id !== not));
  return turn[Math.min(turn.length - 1, Math.floor(random() * turn.length))]?.scene;
}

// --- the punishment session ---------------------------------------------------------

/**
 * What a try is judged by: always the clip's own rules, however often it
 * failed. A clip that became a loop or got a spend prompt after it was drawn is
 * treated as if it hadn't.
 */
export function punishAttempt(scene: SceneInput, policy: WatchPolicy): { scene: SceneInput; policy: WatchPolicy } {
  return {
    scene: { ...scene, markers: scene.markers.filter((m) => m.check !== "spend") },
    policy: policy.rules.includes("exposure")
      ? { ...policy, rules: policy.rules.includes("prompts") ? ["attention", "prompts"] : ["attention"], allowUserPause: false }
      : policy,
  };
}
