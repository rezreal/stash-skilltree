// What the choice screen and the player say about punishment videos.
// Pure, tested under node --test.
import type { PunishPool, PunishState } from "../play/punishments.ts";
import type { DailySeriesCard } from "../play/index.ts";
import { plural } from "./format.ts";

export const PUNISH_LABEL = "PUNISHMENT";

/** a rule ended the attempt; one the viewer stopped "doesn't count" instead */
export const FAILED_TITLE = "You failed this clip";

const inARow = (n: number) => `${plural(n, "failed clip")}${n === 1 ? "" : " in a row"}`;

export function failHint(after: number): string {
  return after === 1
    ? "A failed clip draws a punishment video. Stopping a clip yourself never counts."
    : `${inARow(after)} draw a punishment video. A passed clip starts the count again, stopping one yourself never counts.`;
}

/** What a failed attempt did. `punishment`: it was a try at the punishment itself. */
export function failText(state: PunishState, after: number, punishment: boolean): string {
  if (punishment) return state.sceneId === undefined ? "This punishment is already done." : "Your punishment stays until you pass it.";
  if (state.sceneId !== undefined) return `${after === 1 ? "A failed clip" : inARow(after)}: a punishment video is waiting. Nothing else starts until you pass it.`;
  if (state.fails === 0) return `${inARow(after)}, but no clip can be drawn as a punishment. The count starts again.`;
  return `Failed clips in a row: ${state.fails} of ${after}`;
}

/** Why there would be no punishment right now; undefined when there would be. */
export function noPunishmentText(pool: PunishPool): string | undefined {
  if (pool.clips.length > 0) return undefined;
  return pool.tagged === 0 ? "No clip has the punishment tag yet, so none can be drawn." : "Every clip with the punishment tag is a loop or asks for coins, so none can be drawn.";
}

/** Daily series that lose their run when the punishment isn't passed in time. */
export function seriesAtRisk(cards: readonly DailySeriesCard[]): DailySeriesCard[] {
  return cards.filter((c) => c.status.state === "due" && c.status.run > 0 && c.status.deadline !== undefined);
}
