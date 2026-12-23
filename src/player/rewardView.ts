// What the choice screen, the summary and the player say about reward videos.
// Pure, tested under node --test.
import { GOOD_QUALITY, RUN_LENGTH, type RewardPool, type RewardStep } from "../play/rewards.ts";
import { plural } from "./format.ts";

const NEEDED = `${GOOD_QUALITY * 100}% quality and no missed prompt`;

export const REWARD_LABEL = "Reward · nothing is counted";

export const RUN_HINT = `Watch ${RUN_LENGTH} clips in a row with at least ${NEEDED} to earn a reward video.`;

/** "5 h 12 min", "12 min", "less than a minute" */
export function rewardTimeLeft(until: Date, nowMs: number): string {
  const min = Math.floor((until.getTime() - nowMs) / 60_000);
  if (min < 1) return "less than a minute";
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h ${min % 60} min`;
}

/** local "04:00" */
export function clock(d: Date): string {
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/** Why a voucher can't be drawn right now. */
export function emptyPoolText(pool: Pick<RewardPool, "tagged" | "excluded">): string {
  const left = pool.tagged - pool.excluded;
  if (pool.tagged === 0) return "No clip in your tree has the reward tag yet.";
  if (left <= 0) return "Every reward clip in your tree is a loop or has a tag you excluded.";
  return (
    `${plural(left, "reward clip")} in your tree, but none is open to you yet. ` +
    "They open with your levels, and new ones in each performer's date order."
  );
}

/** The summary's line about the reward run. */
export function rewardStepText(s: RewardStep): string {
  if (s.voucher) return `${RUN_LENGTH} very good clips in a row: you earned a reward video. Draw it on the next screen.`;
  if (s.run > s.before) return `Very good clip: ${s.run} of ${RUN_LENGTH} toward a reward video`;
  const why =
    s.missedPrompts > 0
      ? plural(s.missedPrompts, "missed prompt")
      : `quality ${Math.floor(s.quality * 100 + 1e-6)}%, needs ${GOOD_QUALITY * 100}%`;
  return s.before > 0 ? `The reward run starts again: ${why}` : `Doesn't count toward a reward video: ${why}`;
}
