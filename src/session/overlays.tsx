// Session overlays over stash's scene player: inattention pause, spend
// prompt, aborted, stopped early (with "Keep watching" and the "Not counted"
// bar that follows it), complete summary, loop saved.
//
// SpendDialog, CompleteSummary and LoopSaved are copied from
// src/player/PlayerScreen.tsx (private there), adapted to the stash
// overlay: Hold-to-send uses Enter rather than Space (Space inside stash's
// .VideoPlayer is taken by its play/pause handler before React sees it).
// PlayerScreen.tsx is going away; these are the copies to keep.
// Test mode (`test`): the summary is a preview of the would-be commit with
// the rule results and a clear "not saved" note; nothing was written.
import type { ReactNode } from "react";
import { seriesForScene, seriesStatus } from "../play/index.ts";
import type { AbortReason, SessionState } from "../play/types.ts";
import { router } from "../player/api.ts";
import { CoinIcon, PLAY_ROUTE } from "../player/common.tsx";
import {
  formatCoins,
  formatCountdown,
  formatDuration,
  formatFactor,
  formatMinutes,
  formatPercent,
  formatSignedCoins,
  nodeLabel,
} from "../player/format.ts";
import { FAILED_TITLE } from "../player/punishView.ts";
import type { PauseText } from "../player/gazeView.ts";
import { HoldButton } from "../player/HoldButton.tsx";
import { rewardStepText } from "../player/rewardView.ts";
import type { PlayData } from "../player/usePlayData.ts";
import { abortReasonText, baseLabel, earlyStopText, fogLabel, newlyCompleted, newlyVisible, seriesSummaryLine } from "../player/view.ts";
import { OverlayInteractive } from "../stashplayer/OverlayHost.tsx";
import type { RuleResult } from "./controller.ts";
import { freeSpendDefault, parseChosenSpend } from "../player/markers.ts";
import { PunishLink } from "./PunishGate.tsx";
import type { OpenSpend, SaveState, StartSnapshot } from "./useSkilltreeSession.ts";

export const TEST_NOT_SAVED = "Test mode – not saved";

/** test mode: each rule of the policy and how it went */
export function RuleResults(props: { results: RuleResult[] }) {
  if (props.results.length === 0) return null;
  return (
    <div className="stp-breakdown stp-test-rules" aria-label="Rule results">
      {props.results.map((r) => (
        <div key={r.rule} className="stp-row">
          <span className="stp-soft">{r.label}</span>
          <span className="stp-mono">
            {r.value}{" "}
            <span className={r.passed === undefined ? "stp-muted" : r.passed ? "stp-blue" : "stp-orange"}>
              {r.passed === undefined ? "· not scored" : r.passed ? "· passed" : "· failed"}
            </span>
          </span>
        </div>
      ))}
    </div>
  );
}

function PauseIcon() {
  return (
    <svg width="36" height="36" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="stp-orange" aria-hidden="true">
      <rect x="6" y="5" width="4" height="14" rx="1" />
      <rect x="14" y="5" width="4" height="14" rx="1" />
    </svg>
  );
}

/**
 * Paused for inattention. `compact`: the gaze callout carries the message
 * where the viewer is looking, so the video only shows that it is paused.
 * `countdown: false`: the callout is over the video itself ("look away") and
 * already counts down.
 * Lets clicks through, so stash's controls stay usable.
 */
export function InattentionOverlay(props: { text: PauseText; abortInSec: number; compact?: boolean; countdown?: boolean; fails: boolean }) {
  return (
    <div className={`stp-overlay stp-sp-passive${props.compact ? " is-compact" : ""}`} role="alertdialog" aria-label="Paused">
      <PauseIcon />
      {!props.compact && (
        <>
          <div className="stp-overlay-title">{props.text.title}</div>
          <div className="stp-soft">{props.text.hint}</div>
        </>
      )}
      {props.countdown !== false && (
        <div className="stp-small stp-mono stp-orange">aborts in {formatCountdown(props.abortInSec)} · {props.fails ? "then you fail this clip" : "this attempt won’t count"}</div>
      )}
    </div>
  );
}

/**
 * A spend prompt. A free one ("?" title) asks how much: a whole number from
 * 1 to the balance, starting at min(10, balance); Hold to send spends that.
 */
export function SpendDialog(props: { open: OpenSpend; balance: number; onAccept: (amount?: number) => void; onDecline: () => void }) {
  const { prompt, deadlineMs } = props.open;
  const free = !!prompt.free;
  const [text, setText] = React.useState(() => String(freeSpendDefault(props.balance)));
  const left = (deadlineMs - Date.now()) / 1000;
  const affordable = props.balance >= prompt.amount;
  const chosen = free ? parseChosenSpend(text, props.balance) : prompt.amount;
  const amount = chosen ?? prompt.amount;
  return (
    <div className="stp-overlay is-light stp-sp-active">
      <div className="stp-dialog" role="dialog" aria-modal="true" aria-labelledby="stp-sp-spend-title">
        <div className="stp-dialog-head">
          <span className="stp-gold">
            <CoinIcon size={34} />
          </span>
          <div className="stp-col">
            <span id="stp-sp-spend-title" className="stp-dialog-title">
              {free ? "Send stashcoins – you choose how many" : `Send ${formatCoins(prompt.amount)} stashcoins`}
            </span>
            <span className="stp-small stp-mono stp-muted">
              marker {formatDuration(prompt.window.start)} · confirm within {formatCountdown(left)}
            </span>
          </div>
        </div>
        {free && affordable && (
          <label className="stp-spend-amount">
            <span>Amount</span>
            <input
              type="number"
              inputMode="numeric"
              autoFocus
              className="stp-mono"
              min={1}
              max={Math.floor(props.balance)}
              step={1}
              value={text}
              onChange={(e) => setText(e.currentTarget.value)}
              aria-invalid={chosen === undefined}
            />
          </label>
        )}
        <div className="stp-balance-row stp-mono">
          <span>balance</span>
          <span>
            {formatCoins(props.balance)} → {formatCoins(props.balance - amount)}
          </span>
        </div>
        {!affordable ? (
          <p className="stp-error stp-small">You have {formatCoins(props.balance)} stashcoins, not enough for this prompt.</p>
        ) : (
          <>
            {chosen === undefined && (
              <p className="stp-error stp-small" role="status">
                Choose a whole number from 1 to {formatCoins(props.balance)}.
              </p>
            )}
            <HoldButton
              label="Hold to send"
              hint="Press and hold for a second (mouse, touch, or hold Enter)"
              autoFocus={!free}
              disabled={chosen === undefined}
              onConfirm={() => (chosen !== undefined ? props.onAccept(free ? chosen : undefined) : undefined)}
            />
          </>
        )}
        <button type="button" className="stp-btn stp-btn-outline" onClick={props.onDecline}>
          Decline · this clip fails
        </button>
      </div>
    </div>
  );
}

/** "Nothing was saved." (a fail is counted, so there it only says what it didn't bring), and where the coins sent during the attempt went: nowhere */
function NothingSaved(props: { spent: number; failed?: boolean }) {
  return (
    <div className="stp-small stp-muted">
      {props.failed ? "No coins and no progress." : "Nothing was saved."}{props.spent > 0 ? ` The ${formatCoins(props.spent)} stashcoins you sent stay in your balance.` : ""}
    </div>
  );
}

/** what a failed attempt did to the count (punishView's failText) */
export interface FailNote {
  /** being stored: what comes next isn't known yet */
  saving?: boolean;
  text?: string;
  /** the punishment clip that is due now */
  punishment?: string;
}

function FailLine(props: { fail?: FailNote }) {
  const { fail } = props;
  if (!fail) return null;
  return (
    <div className={fail.punishment !== undefined ? "stp-tone-red stp-strong" : "stp-soft"} role="status">
      {fail.saving ? "Counting this attempt…" : fail.text}
    </div>
  );
}

/** A punishment video that was passed: nothing is counted, everything is open again. */
export function PunishmentDone(props: { save: SaveState; onRetrySave: () => void }) {
  const { save } = props;
  const { Link } = router();
  return (
    <div className="stp-overlay stp-sp-active" role="dialog" aria-label="Punishment video">
      <div className="stp-overlay-title">{save.status === "saved" ? "Punishment done" : "You passed it"}</div>
      {save.status === "error" ? (
        <>
          <p className="stp-error" role="alert">
            Could not save it, so the punishment is still open: {save.error}
          </p>
          <div className="stp-overlay-actions">
            <button type="button" className="stp-btn stp-btn-orange" onClick={props.onRetrySave}>
              Try saving again
            </button>
          </div>
        </>
      ) : save.status === "saved" ? (
        <>
          <div className="stp-soft">Everything is open again, and the count starts at zero. No coins, no progress.</div>
          <div className="stp-overlay-actions">
            <Link to={PLAY_ROUTE} className="stp-btn stp-btn-orange">
              Back to choices
            </Link>
          </div>
        </>
      ) : (
        <Saving>Saving…</Saving>
      )}
    </div>
  );
}

/**
 * The clip was stopped before its end because it can't be passed any more.
 * Keep watching goes on from here without anything counting.
 */
export function EarlyStopOverlay(props: {
  reason: AbortReason | undefined;
  spent: number;
  /** without it (a punishment is due, or this is one) the clip can't be watched on */
  onKeepWatching?: () => void;
  onRetry: () => void;
  /** a rule failed it (FAILED_TITLE) */
  failed?: boolean;
  fail?: FailNote;
}) {
  const { Link } = router();
  const { fail } = props;
  const keep = props.onKeepWatching;
  return (
    <div className="stp-overlay stp-sp-active stp-sp-early" role="alertdialog" aria-labelledby="stp-sp-early-title" aria-describedby="stp-sp-early-why">
      <div id="stp-sp-early-title" className="stp-overlay-title">
        {props.failed ? FAILED_TITLE : "This attempt can’t count any more"}
      </div>
      <div id="stp-sp-early-why" className="stp-soft">
        {earlyStopText(props.reason)}
      </div>
      <FailLine fail={fail} />
      <NothingSaved spent={props.spent} failed={props.failed} />
      <div className="stp-overlay-actions">
        {fail?.punishment !== undefined ? (
          <PunishLink sceneId={fail.punishment} />
        ) : (
          <>
            {keep && (
              <button type="button" className="stp-btn stp-btn-orange" onClick={keep} disabled={fail?.saving}>
                Keep watching
              </button>
            )}
            <button type="button" className={`stp-btn ${keep ? "stp-btn-outline" : "stp-btn-orange"}`} onClick={props.onRetry} disabled={fail?.saving}>
              Try again
            </button>
          </>
        )}
        <Link to={PLAY_ROUTE} className="stp-btn stp-btn-outline">
          Back to choices
        </Link>
      </div>
      {keep && fail?.punishment === undefined && (
        <div className="stp-small stp-muted">If you keep watching, the rest plays without checks and nothing is saved.</div>
      )}
    </div>
  );
}

/** The top bar while an early-stopped clip is watched on: the label stays, the ways out hide with the controls. */
export function NotCountedBar(props: { onRetry: () => void }) {
  const { Link } = router();
  return (
    <div className="stp-sp-top">
      <div className="stp-sp-bar is-unscored">
        <span className="stp-sp-state stp-tone-muted" role="status" title="You are watching without checks; nothing is saved">
          Not counted
        </span>
        <OverlayInteractive className="stp-sp-actions stp-sp-unscored-actions">
          <button type="button" className="stp-sp-chip" onClick={props.onRetry}>
            Try again
          </button>
          <Link to={PLAY_ROUTE} className="stp-sp-chip">
            Back to choices
          </Link>
        </OverlayInteractive>
      </div>
    </div>
  );
}

export function AbortedOverlay(props: { reason: AbortReason | undefined; spent: number; onRetry: () => void; testResults?: RuleResult[]; failed?: boolean; fail?: FailNote }) {
  const { Link } = router();
  return (
    <div className="stp-overlay stp-sp-active" role="alertdialog" aria-label="Aborted">
      {props.testResults && <span className="stp-test-badge">{TEST_NOT_SAVED}</span>}
      <div className="stp-overlay-title">{props.failed ? FAILED_TITLE : "This attempt doesn’t count"}</div>
      <div className="stp-soft">{abortReasonText(props.reason)}</div>
      {props.testResults && <RuleResults results={props.testResults} />}
      <FailLine fail={props.fail} />
      <NothingSaved spent={props.spent} failed={props.failed} />
      <div className="stp-overlay-actions">
        {props.fail?.punishment !== undefined && <PunishLink sceneId={props.fail.punishment} />}
        <Link to={PLAY_ROUTE} className={`stp-btn ${props.fail?.punishment !== undefined ? "stp-btn-outline" : "stp-btn-orange"}`}>
          Back to choices
        </Link>
        {props.fail?.punishment === undefined && (
          <button type="button" className="stp-btn stp-btn-outline" onClick={props.onRetry} disabled={props.fail?.saving}>
            Try again
          </button>
        )}
      </div>
    </div>
  );
}

function Saving(props: { children: ReactNode }) {
  return (
    <p className="stp-soft" role="status">
      <span className="spinner-border spinner-border-sm mr-2" aria-hidden="true" />
      {props.children}
    </p>
  );
}

export function CompleteSummary(props: {
  start: StartSnapshot;
  data: PlayData;
  session: SessionState;
  save: SaveState;
  promptCount: number;
  onRetrySave: () => void;
  /** test mode: rule results; the summary is a preview, nothing was saved */
  testResults?: RuleResult[];
  /** extra summary blocks (the gaze regions) */
  children?: ReactNode;
}) {
  const { start, data, session, save } = props;
  const { Link } = router();
  const test = props.testResults !== undefined;
  const commit = save.status === "saved" || save.status === "error" || save.status === "preview" ? save.commit : undefined;
  const saved = save.status === "saved";

  const completed = saved ? newlyCompleted(start.progress, data.progress) : [];
  const revealed = saved ? newlyVisible(start.visibility, data.visibility) : [];
  const nodes = data.graph.sceneNodes.get(start.scene.id) ?? [];
  const title = test
    ? nodes.length > 0
      ? `Would count toward ${nodes.map(nodeLabel).join(", ")}`
      : "All rules met"
    : completed.length > 0
      ? `${completed.map(nodeLabel).join(", ")} complete`
      : nodes.length > 0
        ? `Counts toward ${nodes.map(nodeLabel).join(", ")}`
        : "Clip complete";

  const b = commit?.breakdown;
  const passed = session.prompts.filter((p) => p.passed).length;
  const quality = [
    start.policy.rules.includes("attention") ? `attention ${formatPercent(session.attendedFraction)}` : undefined,
    props.promptCount > 0 ? `prompts ${passed}/${props.promptCount}` : undefined,
  ]
    .filter((s) => s !== undefined)
    .join(", ");
  const before = start.ledger.balance;
  const after = commit ? before + commit.earnedNow - commit.spentNow : before;
  // daily series this scene is a part of, judged on the reloaded library
  const seriesLines = saved
    ? seriesForScene(data.library.series, start.scene.id).map((s) =>
        seriesSummaryLine(s, seriesStatus(s, data.graph.scenes, new Date(), data.dayStartHour)),
      )
    : [];

  return (
    <div className="stp-overlay is-dark stp-sp-active">
      <div className="stp-summary" role="dialog" aria-labelledby="stp-sp-summary-title">
        <div className="stp-col">
          {test ? <span className="stp-test-badge">{TEST_NOT_SAVED}</span> : <span className="stp-eyebrow">Clip counted</span>}
          <span id="stp-sp-summary-title" className="stp-summary-title">
            {title}
          </span>
          {test && (
            <span className="stp-small stp-soft">
              This is what the clip would have earned. No coins, completions or exposure were written.
            </span>
          )}
        </div>
        {props.testResults && <RuleResults results={props.testResults} />}
        {save.status === "saving" && <Saving>Saving…</Saving>}
        {save.status === "error" && (
          <div role="alert" className="stp-col">
            <p className="stp-error">Could not save: {save.error}</p>
            <button type="button" className="stp-btn stp-btn-outline" onClick={props.onRetrySave}>
              Try saving again
            </button>
          </div>
        )}
        {b && commit && (
          <div className="stp-breakdown">
            <div className="stp-row">
              <span className="stp-soft">{baseLabel(start.scene.durationSec)}</span>
              <span className="stp-mono">{Number(b.base.toFixed(1))}</span>
            </div>
            <div className="stp-row">
              <span className="stp-soft">Quality{quality ? ` · ${quality}` : ""}</span>
              <span className="stp-mono">{formatFactor(b.quality)}</span>
            </div>
            {b.rewardMult !== 1 && (
              <div className="stp-row">
                <span className="stp-soft">Clip multiplier</span>
                <span className="stp-mono">{formatFactor(b.rewardMult)}</span>
              </div>
            )}
            {b.repeatFactor !== 1 && (
              <div className="stp-row">
                <span className="stp-soft">Repeat · watched {start.scene.completions} times before</span>
                <span className="stp-mono">{formatFactor(b.repeatFactor)}</span>
              </div>
            )}
            {b.streakBonus !== 1 && (
              <div className="stp-row">
                <span className="stp-soft">Streak · day {start.streak.days}</span>
                <span className="stp-mono">{formatFactor(b.streakBonus)}</span>
              </div>
            )}
            <div className="stp-row stp-row-sep">
              <span className="stp-soft">{test ? "Would earn" : "Earned"}</span>
              <span className="stp-mono stp-blue">{formatSignedCoins(commit.earnedNow)}</span>
            </div>
            {commit.spentNow > 0 && (
              <div className="stp-row">
                <span className="stp-soft">{test ? "Would spend in this clip" : "Spent in this clip"}</span>
                <span className="stp-mono stp-orange">{formatSignedCoins(-commit.spentNow)}</span>
              </div>
            )}
            <div className="stp-row stp-strong">
              <span>{test ? "Balance (unchanged)" : "Balance"}</span>
              <span className="stp-mono stp-gold-text">
                {test ? `${formatCoins(before)} · would be ${formatCoins(after)}` : `${formatCoins(before)} → ${formatCoins(after)}`}
              </span>
            </div>
          </div>
        )}
        {seriesLines.map((line) => (
          <div key={line} className="stp-fog-line stp-series-line">
            <span className="stp-fog-dot" aria-hidden="true" />
            {line}
          </div>
        ))}
        {save.status === "saved" && save.reward && (
          <div className={`stp-fog-line${save.reward.voucher ? " stp-gold-text stp-strong" : ""}`} role="status">
            <span className="stp-fog-dot" aria-hidden="true" />
            {rewardStepText(save.reward)}
          </div>
        )}
        {saved && revealed.length > 0 && (
          <div className="stp-fog-line">
            <span className="stp-fog-dot" aria-hidden="true" />
            Out of the fog: {revealed.map((k) => fogLabel(k, data.visibility.get(k))).join(" · ")}
          </div>
        )}
        {props.children}
        <Link to={PLAY_ROUTE} className="stp-btn stp-btn-orange stp-btn-lg">
          Choose next
        </Link>
      </div>
    </div>
  );
}

export function LoopSaved(props: {
  save: SaveState;
  previousSec: number;
  minMinutes?: number;
  onRetry: () => void;
  onAgain: () => void;
  /** extra summary blocks (the gaze regions) */
  children?: ReactNode;
}) {
  const { save } = props;
  const { Link } = router();
  return (
    <div className="stp-overlay is-dark stp-sp-active">
      <div className="stp-summary" role="dialog" aria-labelledby="stp-sp-loop-title">
        {save.status === "saving" && <Saving>Saving the minutes…</Saving>}
        {save.status === "error" && (
          <div role="alert" className="stp-col">
            <p className="stp-error">Could not save the minutes: {save.error}</p>
            <button type="button" className="stp-btn stp-btn-outline" onClick={props.onRetry}>
              Try again
            </button>
          </div>
        )}
        {(save.status === "saved" || save.status === "preview") && (
          <>
            <div className="stp-col">
              {save.status === "preview" ? (
                <span className="stp-test-badge">{TEST_NOT_SAVED}</span>
              ) : (
                <span className="stp-eyebrow">Loop saved</span>
              )}
              <span id="stp-sp-loop-title" className="stp-summary-title">
                {formatMinutes(save.exposureSec ?? 0)} {save.status === "preview" ? "would be added" : "added"}
              </span>
            </div>
            <div className="stp-breakdown">
              <div className="stp-row">
                <span className="stp-soft">{save.status === "preview" ? "Total exposure (not stored)" : "Total exposure"}</span>
                <span className="stp-mono">
                  {formatMinutes(props.previousSec + (save.exposureSec ?? 0))}
                  {props.minMinutes ? ` / ${props.minMinutes} min` : ""}
                </span>
              </div>
            </div>
            {props.children}
          </>
        )}
        <div className="stp-overlay-actions">
          <Link to={PLAY_ROUTE} className="stp-btn stp-btn-orange">
            Choose next
          </Link>
          {(save.status === "saved" || save.status === "preview") && (
            <button type="button" className="stp-btn stp-btn-outline" onClick={props.onAgain}>
              Play again
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
