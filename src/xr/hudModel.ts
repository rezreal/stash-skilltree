// The session's state -> the headset HUD's model (./hud.ts). Pure: the
// session overlay passes in what it already computed for the desktop view.
import type { BannerTone, BannerView } from "../checks/wording.ts";
import { FAILED_TITLE } from "../player/punishView.ts";
import { REWARD_LABEL } from "../player/rewardView.ts";
import type { HudButton, HudModel, HudPrompt, HudTone } from "./hud.ts";

export interface SessionHudInput {
  test: boolean;
  phase: { label: string; tone: HudTone };
  notice?: { text: string; tone: string };
  /** formatted */
  coins: string;
  chip: { value: string; label: string; tone: HudTone };
  /** the rule closest to failing and its room (the score chip's risk) */
  risk?: { text: string; danger: boolean };
  /** the prompt banner rows (bannerViews) */
  banners: BannerView[];
  /** paused for inattention */
  inattention?: { title: string; back: string; abortInSec: number };
  /** grace warning text */
  grace?: string;
  spend?: { amount: string; balanceAfter: string; leftSec: number; affordable: boolean };
  /** a mail draft is open: it can only be written on the page */
  mail?: boolean;
  /** failed: by a rule; early: it can't pass any more, the viewer may keep watching (unless canKeep is false) */
  aborted?: { reason: string; failed?: boolean; early?: boolean; canKeep?: boolean };
  /** watching on after an early stop: nothing is checked or saved */
  unscored?: boolean;
  complete?: { title: string };
  stopLabel: string;
  canStop: boolean;
  canRetry: boolean;
}

const BANNER_TONE: Record<BannerTone, HudTone> = {
  active: "blue",
  replaying: "orange",
  passed: "green",
  missed: "red",
};

function countdown(sec: number): string {
  const s = Math.max(0, Math.ceil(sec));
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : `${s} s`;
}

export function promptRow(v: BannerView): HudPrompt {
  const detail =
    v.hint ?? v.note ?? v.shareText ?? (v.secondsLeft !== undefined && v.tone === "active" ? `${Math.ceil(v.secondsLeft)} s` : undefined);
  return {
    instruction: v.instruction,
    ...(v.status ? { status: v.status } : {}),
    progress: v.progress,
    ...(detail ? { detail } : {}),
    tone: BANNER_TONE[v.tone],
  };
}

/**
 * The bar's one line of text: a warning to act on now, then the rule at risk,
 * then hints. The signs differ too, not only the colors.
 */
function barNotice(i: SessionHudInput): HudModel["notice"] {
  if (i.notice?.tone === "warning") return { text: i.notice.text, warning: true };
  if (i.risk) return { text: `${i.risk.danger ? "■" : "▲"} ${i.risk.text}`, warning: true, ...(i.risk.danger ? { danger: true } : {}) };
  return i.notice ? { text: i.notice.text, warning: false } : undefined;
}

/**
 * A reward video: the label and until when it is open; at its end what comes
 * next. No Stop, score or prompts, because nothing runs behind it.
 */
export function rewardHudModel(i: { coins: string; openUntil?: string; end?: "finished" | "locked" | undefined }): HudModel {
  return {
    test: false,
    state: { label: REWARD_LABEL, tone: "gold" },
    ...(i.openUntil !== undefined && !i.end ? { notice: { text: `Open until ${i.openUntil}`, warning: false } } : {}),
    coins: i.coins,
    prompts: [],
    ...(i.end === "finished" ? { alert: { title: "That was your reward", detail: `It stays open until ${i.openUntil}.`, tone: "gold" as const } } : {}),
    ...(i.end === "locked"
      ? { alert: { title: "This reward isn’t open any more", detail: "Take the headset off to choose the next clip.", tone: "muted" as const } }
      : {}),
    buttons: i.end === "finished" ? [{ id: "retry", label: "Watch again", tone: "gold" }] : [],
  };
}

export function sessionHudModel(i: SessionHudInput): HudModel {
  if (i.unscored) {
    return {
      test: i.test,
      state: { label: "Not counted", tone: "muted" },
      coins: i.coins,
      prompts: [],
      buttons: i.canRetry ? [{ id: "retry", label: "Try again", tone: "muted" }] : [],
    };
  }
  const buttons: HudButton[] = [];
  let alert: HudModel["alert"];
  if (i.aborted) {
    alert = {
      title: i.aborted.failed ? FAILED_TITLE : i.aborted.early ? "This attempt can’t count any more" : "This attempt doesn’t count",
      detail: i.aborted.reason,
      tone: "red",
    };
    if (i.aborted.early && i.aborted.canKeep !== false) buttons.push({ id: "keep-watching", label: "Keep watching", tone: "orange" });
    if (i.canRetry) buttons.push({ id: "retry", label: "Try again", tone: "blue" });
  } else if (i.complete) {
    alert = { title: i.complete.title, detail: "Take the headset off for the full summary.", tone: "green" };
  } else if (i.spend) {
    alert = {
      title: `Send ${i.spend.amount} stashcoins?`,
      detail: i.spend.affordable
        ? `balance after: ${i.spend.balanceAfter} · decide within ${countdown(i.spend.leftSec)}`
        : "Not enough stashcoins for this prompt.",
      tone: "gold",
    };
    if (i.spend.affordable) buttons.push({ id: "spend-accept", label: "Send", tone: "gold" });
    buttons.push({ id: "spend-decline", label: "Decline · clip fails", tone: "red" });
  } else if (i.inattention) {
    alert = { title: i.inattention.title, detail: `${i.inattention.back} · aborts in ${countdown(i.inattention.abortInSec)}`, tone: "red" };
  } else if (i.mail) {
    alert = { title: "Mail draft open", detail: "Write and send it on the page (take the headset off).", tone: "orange" };
  } else if (i.grace) {
    alert = { title: i.grace, detail: "The clip pauses if you stay away.", tone: "orange" };
  }
  if (!i.aborted && !i.complete) {
    buttons.push({ id: "stop", label: i.stopLabel, tone: "red", disabled: !i.canStop });
  }
  const notice = barNotice(i);
  return {
    test: i.test,
    state: i.phase,
    ...(notice ? { notice } : {}),
    coins: i.coins,
    score: i.chip,
    prompts: i.aborted || i.complete ? [] : i.banners.map(promptRow),
    ...(alert ? { alert } : {}),
    buttons,
  };
}
