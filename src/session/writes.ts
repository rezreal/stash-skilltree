// Every write a viewing session can make goes through a SessionWriter, and
// the only way to get one is sessionWriter(client, persist). Test mode passes
// persist = false and gets none: the session's end then builds the would-be
// commit (pure) and shows it as a preview, and a loop's minutes are only
// counted, because there is nothing to call. useSkilltreeSession imports no
// write function itself (test/session/writes.test.ts checks that).
// Pure apart from the writer; tested under node --test.
import type { Id } from "../core/types.ts";
import { commitSession, saveExposure } from "../play/commit.ts";
import { saveGazeRegions, type SavedRegions } from "../play/gazeRegions.ts";
import type { RegionSeconds } from "../prompts/regionHeatmap.ts";
import type { RewardStep } from "../play/rewards.ts";
import type { SessionCommit } from "../play/types.ts";
import type { StashClient } from "../stash/client.ts";

export interface SessionWriter {
  /** a complete session's scene fields (st.completed_at, completions, earned, spent) */
  commit(c: SessionCommit): Promise<void>;
  /** a loop's total exposure (st.exposure_seconds) */
  saveExposure(sceneId: Id, totalSec: number): Promise<void>;
  /** the session's gaze regions added to each performer (st.gaze_regions) */
  saveGazeRegions(performerIds: readonly Id[], sec: RegionSeconds): Promise<SavedRegions>;
}

/** The session's writer; undefined when it must not persist (test mode). */
export function sessionWriter(client: StashClient, persist: boolean): SessionWriter | undefined {
  if (!persist) return undefined;
  return {
    commit: (c) => commitSession(client, c),
    saveExposure: (sceneId, totalSec) => saveExposure(client, sceneId, totalSec),
    saveGazeRegions: (performerIds, sec) => saveGazeRegions(client, performerIds, sec),
  };
}

/** The writer of a punishment video: passing it is all that is stored. */
export function punishmentWriter(pass: () => Promise<unknown>): SessionWriter {
  return {
    commit: async () => void (await pass()),
    saveExposure: async () => undefined,
    saveGazeRegions: async () => ({ totals: new Map(), failed: [] }),
  };
}

export type SaveState =
  | { status: "idle" }
  | { status: "saving" }
  /** reward: what the clip did to the reward run */
  | { status: "saved"; commit?: SessionCommit; exposureSec?: number; reward?: RewardStep }
  | { status: "error"; error: string; commit?: SessionCommit }
  /** test mode: what would have been saved; nothing was */
  | { status: "preview"; commit?: SessionCommit; exposureSec?: number };

const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

/**
 * The end of a complete session: builds the commit (or takes the prepared
 * one of a retry), writes it and reloads the play data. Without a writer
 * the result is a preview of the same commit and nothing else happens (no
 * write, no reload).
 */
export async function finishComplete(input: {
  writer: SessionWriter | undefined;
  build: () => SessionCommit;
  prepared?: SessionCommit;
  reload: () => Promise<void>;
  /** counts the saved clip toward a reward video; never called without a writer */
  settle?: (c: SessionCommit) => Promise<RewardStep | undefined>;
}): Promise<SaveState> {
  let c = input.prepared;
  try {
    c = c ?? input.build();
    if (!input.writer) return { status: "preview", commit: c };
    await input.writer.commit(c);
  } catch (err) {
    return { status: "error", error: errorText(err), commit: c };
  }
  await input.reload();
  // the clip is saved either way: a tag write that fails is made up for later (rewards.ts)
  const reward = await input.settle?.(c).catch(() => undefined);
  return { status: "saved", commit: c, ...(reward ? { reward } : {}) };
}

/**
 * Stores a loop's total exposure. "skipped" without a writer: the minutes
 * count for this session (and may complete it) but are not stored.
 */
export async function storeExposure(
  writer: SessionWriter | undefined,
  sceneId: Id,
  totalSec: number,
): Promise<"stored" | "skipped"> {
  if (!writer) return "skipped";
  await writer.saveExposure(sceneId, totalSec);
  return "stored";
}
