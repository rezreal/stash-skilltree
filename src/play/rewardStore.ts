// The writes of reward videos: st.reward_* on the reward tag and
// st.rewarded_at on the drawn scene. Nothing else is written, so watching a
// reward can't count as progress.
//
// Each step reads the tag fresh inside one Web Lock, so two tabs of a browser
// take turns. Between devices the last draw wins: both write the same
// st.reward_drawn, so only one voucher is used, and each reads the tag again
// before the clip plays. (Without a secure context there are no Web Locks;
// two tabs then behave like two devices.)

import type { Id, SceneInput } from "../core/types.ts";
import type { StashClient } from "../stash/client.ts";
import { tagKind, type CustomFields } from "../stash/fields.ts";
import { updateTagFields } from "../stash/tags.ts";
import { parsePolicyTag } from "./policy.ts";
import {
  FIND_POLICY_TAGS,
  FIND_TAG_FIELDS,
  policyTagsVariables,
  SCENE_UPDATE_FIELDS,
  type FindPolicyTagsResult,
  type FindTagFieldsResult,
} from "./queries.ts";
import {
  foldRewards,
  parseRewardState,
  parseRewardTags,
  rewardStatus,
  vouchers,
  type RewardState,
  type RewardStep,
  type RewardTagInput,
} from "./rewards.ts";
import type { PolicyTagInput } from "./types.ts";

/** The policy and reward tags, in one request. */
export async function loadPlayTags(client: StashClient): Promise<{ policyTags: PolicyTagInput[]; rewardTags: RewardTagInput[] }> {
  const { tags } = (await client.gql<FindPolicyTagsResult>(FIND_POLICY_TAGS, policyTagsVariables())).findTags;
  return { policyTags: tags.filter((t) => tagKind(t) === "policy").map(parsePolicyTag), rewardTags: parseRewardTags(tags) };
}

interface Locks {
  request<T>(name: string, run: () => Promise<T>): Promise<T>;
}

function exclusively<T>(run: () => Promise<T>): Promise<T> {
  const locks = (globalThis.navigator as { locks?: Locks } | undefined)?.locks;
  return locks ? locks.request("skilltree-rewards", run) : run();
}

async function readFields(client: StashClient, tagId: Id): Promise<CustomFields> {
  const res = await client.gql<FindTagFieldsResult>(FIND_TAG_FIELDS, { ids: [tagId], filter: { per_page: -1 } });
  const tag = res.findTags.tags.find((t) => t.id === tagId);
  if (!tag) throw new Error("the reward tag is gone");
  return tag.custom_fields ?? {};
}

const earningFields = (s: RewardState) => ({
  ...(s.since !== undefined ? { "st.reward_since": s.since } : {}),
  "st.reward_run": s.run,
  "st.reward_earned": s.earned,
});

/**
 * Moves the tag's checkpoint past every completion in `scenes`. A tag that
 * hasn't counted yet starts at `startAt`: older clips stay out.
 */
export async function settleRewards(
  client: StashClient,
  tagId: Id,
  scenes: readonly SceneInput[],
  startAt: string,
): Promise<{ state: RewardState; steps: RewardStep[] }> {
  return exclusively(async () => {
    const stored = parseRewardState(await readFields(client, tagId));
    const folded = foldRewards(stored.since === undefined ? { ...stored, since: startAt } : stored, scenes);
    if (folded.state.since !== stored.since) {
      await updateTagFields(client, tagId, { set: earningFields(folded.state), remove: [] });
    }
    return folded;
  });
}

const markRewarded = (client: StashClient, sceneId: Id, at: string) =>
  client.gql(SCENE_UPDATE_FIELDS, { input: { id: sceneId, custom_fields: { partial: { "st.rewarded_at": at } } } });

export type DrawResult =
  | { status: "drawn"; state: RewardState }
  /** nothing to draw for: another tab was faster, or a reward is still there */
  | { status: "unchanged"; state: RewardState }
  /** no clip qualifies; the voucher is kept */
  | { status: "empty"; state: RewardState };

/**
 * Draws the clip of one voucher and stores it: one write on the tag uses the
 * voucher and names the clip, so it is drawn once, whatever happens after.
 * The scene's st.rewarded_at follows; if that fails, the tag's
 * st.reward_drawn_at stands in, and the next draw writes it.
 * A waiting clip that left the tree is drawn again without using a voucher.
 */
export async function drawReward(
  client: StashClient,
  tagId: Id,
  input: {
    scenes: readonly SceneInput[];
    now: Date;
    dayStartHour?: number;
    /** drawClip with the current state */
    pick: (state: RewardState) => SceneInput | undefined;
  },
): Promise<DrawResult> {
  return exclusively(async () => {
    const { scenes, now } = input;
    const fields = await readFields(client, tagId);
    const { state } = foldRewards(parseRewardState(fields), scenes);
    const current = rewardStatus(state, now, input.dayStartHour);
    const lost = current.status === "waiting" && !scenes.some((s) => s.id === current.sceneId);
    if (!lost && (current.status !== "none" || vouchers(state) === 0)) return { status: "unchanged", state };
    const scene = input.pick(state);
    if (!scene) return { status: "empty", state };

    const last = scenes.find((s) => s.id === state.sceneId);
    if (last && state.drawnAt !== undefined && last.rewardedAt !== state.drawnAt) {
      await markRewarded(client, last.id, state.drawnAt);
    }
    const drawnAt = now.toISOString();
    const drawn: RewardState = { ...state, drawn: state.drawn + (lost ? 0 : 1), sceneId: scene.id, drawnAt };
    delete drawn.startedAt;
    await updateTagFields(client, tagId, {
      set: {
        ...earningFields(drawn),
        "st.reward_drawn": drawn.drawn,
        "st.reward_scene": scene.id,
        "st.reward_drawn_at": drawnAt,
      },
      remove: "st.reward_started_at" in fields ? ["st.reward_started_at"] : [],
    });
    await markRewarded(client, scene.id, drawnAt).catch(() => undefined);
    return { status: "drawn", state: drawn };
  });
}

/**
 * Called when the clip is about to play as a reward: the first time starts
 * its day. "locked" when it isn't the viewer's reward (any more).
 */
export async function startReward(
  client: StashClient,
  tagId: Id,
  sceneId: Id,
  now: Date,
  dayStartHour?: number,
): Promise<{ status: "open"; until: Date; state: RewardState } | { status: "locked"; state: RewardState }> {
  return exclusively(async () => {
    let state = parseRewardState(await readFields(client, tagId));
    if (state.sceneId !== sceneId) return { status: "locked", state };
    if (rewardStatus(state, now, dayStartHour).status === "waiting") {
      state = { ...state, startedAt: now.toISOString() };
      await updateTagFields(client, tagId, { set: { "st.reward_started_at": state.startedAt! }, remove: [] });
    }
    const st = rewardStatus(state, now, dayStartHour);
    return st.status === "open" ? { status: "open", until: st.until, state } : { status: "locked", state };
  });
}
