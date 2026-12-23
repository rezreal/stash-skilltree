// The writes of punishment videos: st.punish_* on the punishment tag,
// st.failed_at and st.punished_at on scenes. As with rewards, each step reads
// the tag fresh inside one Web Lock, so two tabs take turns, and a tag write
// that fails is made up for by the next settle.

import type { Id, SceneInput } from "../core/types.ts";
import type { StashClient } from "../stash/client.ts";
import { updateTagFields, type FieldChange } from "../stash/tags.ts";
import { foldFails, parsePunishAfter, parsePunishState, type PunishState } from "./punishments.ts";
import { SCENE_UPDATE_FIELDS } from "./queries.ts";
import { exclusively, readTagFields } from "./tagState.ts";

const LOCK = "skilltree-punishments";
const PENDING_KEYS = ["st.punish_scene", "st.punish_drawn_at"];

const setScene = (client: StashClient, sceneId: Id, fields: Record<string, string>) =>
  client.gql(SCENE_UPDATE_FIELDS, { input: { id: sceneId, custom_fields: { partial: fields } } });

/** A failed attempt at a normal clip; settlePunishments counts it. */
export async function markFailed(client: StashClient, sceneId: Id, at: string): Promise<void> {
  await setScene(client, sceneId, { "st.failed_at": at });
}

type Pick = (not?: Id) => SceneInput | undefined;

/** nothing open any more; counting goes on from `now` */
async function lift(client: StashClient, tagId: Id, fields: Record<string, unknown>, now: Date): Promise<PunishState> {
  const since = now.toISOString();
  const change: FieldChange = { set: { "st.punish_since": since, "st.punish_fails": 0 }, remove: PENDING_KEYS.filter((k) => k in fields) };
  await updateTagFields(client, tagId, change);
  return { since, fails: 0 };
}

/** One write names the clip and uses up the fails, so a reload can't draw again. Without a clip there is no punishment. */
async function draw(client: StashClient, tagId: Id, fields: Record<string, unknown>, scene: SceneInput | undefined, now: Date): Promise<PunishState> {
  if (!scene) return lift(client, tagId, fields, now);
  const at = now.toISOString();
  await updateTagFields(client, tagId, {
    set: { "st.punish_since": at, "st.punish_fails": 0, "st.punish_scene": scene.id, "st.punish_drawn_at": at },
    remove: [],
  });
  // only decides whose turn it is next time
  await setScene(client, scene.id, { "st.punished_at": at }).catch(() => undefined);
  return { since: at, fails: 0, sceneId: scene.id, drawnAt: at };
}

/**
 * Counts what `scenes` say happened since the checkpoint, and draws the
 * punishment when it is due. A tag that hasn't counted yet starts at `startAt`.
 * A drawn clip that stash doesn't have any more is drawn again.
 */
export async function settlePunishments(
  client: StashClient,
  tagId: Id,
  input: {
    scenes: readonly SceneInput[];
    startAt: string;
    now: Date;
    pick: Pick;
    /** asked when the drawn clip isn't among `scenes`: does stash still have it? */
    exists: (sceneId: Id) => Promise<boolean>;
  },
): Promise<PunishState> {
  return exclusively(LOCK, async () => {
    const { scenes, now } = input;
    const fields = await readTagFields(client, tagId);
    const stored = parsePunishState(fields);
    const pending = stored.sceneId;
    if (pending !== undefined) {
      if (scenes.some((s) => s.id === pending) || (await input.exists(pending))) return stored;
      return draw(client, tagId, fields, input.pick(pending), now);
    }
    const state = foldFails(stored.since === undefined ? { ...stored, since: input.startAt } : stored, scenes);
    if (state.fails >= parsePunishAfter(fields)) return draw(client, tagId, fields, input.pick(), now);
    if (state.since !== stored.since) {
      await updateTagFields(client, tagId, { set: { "st.punish_since": state.since!, "st.punish_fails": state.fails }, remove: [] });
    }
    return state;
  });
}

/** Runs `change` if `sceneId` is still the open punishment; else gives what is stored. */
function whilePending(
  client: StashClient,
  tagId: Id,
  sceneId: Id,
  change: (fields: Record<string, unknown>) => Promise<PunishState>,
): Promise<PunishState> {
  return exclusively(LOCK, async () => {
    const fields = await readTagFields(client, tagId);
    const state = parsePunishState(fields);
    return state.sceneId === sceneId ? change(fields) : state;
  });
}

/** The punishment was passed: everything else is free again. */
export function passPunishment(client: StashClient, tagId: Id, sceneId: Id, now: Date): Promise<PunishState> {
  return whilePending(client, tagId, sceneId, (fields) => lift(client, tagId, fields, now));
}

/** The clip doesn't play: another one instead, or none when there is no other. */
export function redrawPunishment(client: StashClient, tagId: Id, sceneId: Id, pick: Pick, now: Date): Promise<PunishState> {
  return whilePending(client, tagId, sceneId, (fields) => draw(client, tagId, fields, pick(sceneId), now));
}
