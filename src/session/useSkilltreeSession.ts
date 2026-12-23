// A Skilltree viewing session driven by any video behind a VideoHandle
// (stash's scene player, see src/stashplayer/). Does what PlayerScreen's
// session did over its own <video>:
// - ticks every 250 ms with handle.currentTime() / paused() / ended() /
//   muted() / volume() and attention from useAttentionSource over the
//   player's container
// - the session's pauseRequested / resumeRequested -> handle.pause({ byPlugin
//   }) / handle.play()
// - handle.onPause(cause): only "other" is the viewer's (pauseByUser); our
//   own pauses, seeks and the clip's end are ignored
// - "ended" -> the session's ended (undecided spend prompts are declined);
//   exposure loops that stash didn't loop start over instead
// - spend prompts pause the video until answered (or their window runs out)
// - mail prompts open a draft at their start; the clip plays on until the
//   marker's end, then waits (paused) until the draft is sent. Sending
//   reports the prompt passed; a draft still unsent when the clip ends fails
// - a complete session is committed once; stopping a loop saves its
//   exposure (so does leaving the page with unsaved loop minutes)
// - Esc / stop() aborts (loops: saves)
// - every tick asks how the clip is going (../play/outlook.ts, shown by the
//   score chip). Once it can't pass any more it is aborted right there, once
//   (not while a prompt, spend prompt or mail draft is open, never for loops
//   or in test mode). The viewer may keep watching: the session stays aborted,
//   so the rest of the clip is a plain viewing that can't save anything
// Nothing is written for any other ending: the session is a transaction.
// Every write goes through the SessionWriter of ./writes.ts; with persist:
// false (test mode) there is none, so a complete session ends in a preview
// of its commit and a loop's minutes are counted but not stored.
import type { Graph, NodeKey, Progress, SceneInput, Visibility } from "../core/types.ts";
import {
  buildCommit,
  answeringPrompt,
  createSession,
  exposureTarget,
  exposureTotal,
  isTerminal,
  OUTLOOK_START,
  policyForScene,
  sessionOutlook,
  step,
  watchOutlook,
  type Outlook,
  type PendingPrompt,
} from "../play/index.ts";
import type { Ledger, PromptResult, SessionCommit, SessionState, SpendEvent, Streak, WatchPolicy } from "../play/types.ts";
import type { RewardStep } from "../play/rewards.ts";
import { errorText } from "../player/common.tsx";
import { mailHoldAt, mailPrompts, nextMail, type MailPrompt } from "../player/mail.ts";
import { missedSpends, pendingSpend, spendAmountFor, spendPrompts, spentInSession, type SpendPrompt } from "../player/markers.ts";
import type { AttentionReading } from "../player/gazeView.ts";
import { useAttentionSource, type AttentionSource } from "../player/useAttentionSource.ts";
import type { PlayData } from "../player/usePlayData.ts";
import { isExposureOnly, previousExposure, promptMarkers } from "../player/view.ts";
import { seekByPlugin } from "../stashplayer/seekLock.ts";
import type { VideoHandle } from "../stashplayer/videoHandle.ts";
import type { MarkerInput } from "../core/types.ts";
import type { Region } from "../prompts/types.ts";
import { isViewerPause, loopWorthSaving, playerRequest, spendDeadlineMs } from "./controller.ts";
import { finishComplete, punishmentWriter, sessionWriter, storeExposure, type SaveState, type SessionWriter } from "./writes.ts";

export type { SaveState } from "./writes.ts";

export const TICK_MS = 250;

/** what the session started from; later reloads don't change it */
export interface StartSnapshot {
  scene: SceneInput;
  policy: WatchPolicy;
  ledger: Ledger;
  streak: Streak;
  visibility: Map<NodeKey, Visibility>;
  progress: Progress;
  graph: Graph;
}

export interface OpenSpend {
  prompt: SpendPrompt;
  deadlineMs: number;
}

export interface SkilltreeSessionInput {
  scene: SceneInput;
  handle: VideoHandle;
  data: PlayData;
  /** refreshes the shared play data (usePlayData's reload) */
  reload: () => Promise<void>;
  /** counts a saved clip toward a reward video (usePlayData's settle) */
  settle?: (c: SessionCommit) => Promise<RewardStep | undefined>;
  /** defaults to the scene's policy from its tags */
  policy?: WatchPolicy;
  /**
   * false: test mode. The session runs as usual but has no writer
   * (writes.ts): nothing is committed or stored, the end shows a preview.
   * Default true.
   */
  persist?: boolean;
  /**
   * A punishment video: called instead of every other write when it was
   * passed. No coins, completion, minutes or gaze regions.
   */
  pass?: () => Promise<unknown>;
  /**
   * The one place each tick's attention passes through, e.g. the checks
   * module's combineAttention(base, presence, required). Default: the
   * reading's own verdict.
   */
  adjustAttention?: (reading: AttentionReading, nowMs: number) => boolean;
  /**
   * Called when the clip ends, before the session evaluates its rules, e.g.
   * the prompt checks' finish() so open prompt windows report their results.
   */
  beforeEnd?: () => void;
  /**
   * While a spiral runs: where the gaze has to stay instead of anywhere on
   * the player (viewport px). Not asked while a spend prompt or a mail draft
   * is open: those are looked at.
   */
  centreRegion?: () => Region | undefined;
  /** the prompt checks' prompts without a final result (checksWiring's pendingPrompts); mail prompts are added here */
  pendingPrompts?: () => PendingPrompt[];
}

export interface SkilltreeSession {
  start: StartSnapshot;
  scene: SceneInput;
  policy: WatchPolicy;
  exposureOnly: boolean;
  /** false in test mode: this session writes nothing */
  persists: boolean;
  /** adds the gaze regions to the performers; undefined in test mode */
  saveGazeRegions: SessionWriter["saveGazeRegions"] | undefined;
  session: SessionState;
  /** how the clip is going: the rule closest to failing and its room */
  outlook: Outlook;
  /** after an early stop: watch on from here without anything counting */
  keepWatching: () => void;
  /** balance minus what this session spent so far (an aborted one spent nothing) */
  balance: number;
  attention: AttentionSource;
  spends: SpendPrompt[];
  prompts: MarkerInput[];
  openSpend: OpenSpend | undefined;
  /** `amount`: the coins chosen for a free spend prompt (clamped to 1..balance; default 10) */
  decideSpend: (prompt: SpendPrompt, accepted: boolean, amount?: number) => void;
  /** the mail draft on screen */
  openMail: MailPrompt | undefined;
  /** the open draft is past its marker's end: the clip waits for Send */
  mailHeld: boolean;
  sendMail: (prompt: MailPrompt) => void;
  save: SaveState;
  /** Esc / Stop: aborts a watched clip, saves a loop */
  stop: () => void;
  /** commits again after a failed save */
  retrySave: () => void;
  /** saves the loop's minutes again after a failed save */
  retryLoopSave: () => void;
  /** a prompt marker's result (prompt checks) */
  reportPrompt: (result: PromptResult) => void;
  /** the latest overall track score 0..1 (replaces the previous one) */
  reportTrack: (score: number) => void;
  /** jumps the player to `sec` (prompt replays); no-op without a player */
  seek: (sec: number) => void;
  videoTime: number;
  furthest: number;
  /** seconds, from the player once known, else the scene's */
  durationSec: number;
}

export function useSkilltreeSession(input: SkilltreeSessionInput): SkilltreeSession {
  const { handle, data, reload, settle } = input;
  // decided once: a session never switches between saving and not saving
  const [writer] = React.useState(() =>
    input.pass ? punishmentWriter(input.pass) : sessionWriter(data.client, input.persist !== false),
  );

  const [start] = React.useState<StartSnapshot>(() => ({
    scene: input.scene,
    policy: input.policy ?? policyForScene(input.scene, data.policyTags),
    ledger: data.ledger,
    streak: data.streak,
    visibility: data.visibility,
    progress: data.progress,
    graph: data.graph,
  }));
  const { scene, policy } = start;
  const exposureOnly = isExposureOnly(policy);
  const spends = React.useMemo(() => spendPrompts(scene.markers), [scene]);
  const prompts = React.useMemo(() => promptMarkers(scene.markers), [scene]);
  const mails = React.useMemo(() => mailPrompts(scene.markers), [scene]);

  const [session, dispatch] = React.useReducer(step, undefined, () =>
    createSession({ scene, policy, nowMs: Date.now(), priorExposureSec: previousExposure(scene) }),
  );
  const sessionRef = React.useRef(session);
  sessionRef.current = session;
  const decidedRef = React.useRef(new Set<string>());

  const [videoTime, setVideoTime] = React.useState(0);
  const [furthest, setFurthest] = React.useState(0);
  const [duration, setDuration] = React.useState(() => {
    const d = handle.duration();
    return Number.isFinite(d) && d > 0 ? d : scene.durationSec;
  });
  const [openSpend, setOpenSpend] = React.useState<OpenSpend | undefined>(undefined);
  const openSpendRef = React.useRef(openSpend);
  openSpendRef.current = openSpend;
  const [openMail, setOpenMail] = React.useState<MailPrompt | undefined>(undefined);
  const openMailRef = React.useRef(openMail);
  openMailRef.current = openMail;
  const [mailHeld, setMailHeld] = React.useState(false);
  const mailHeldRef = React.useRef(mailHeld);
  mailHeldRef.current = mailHeld;
  /** mail prompts sent or failed */
  const mailsDoneRef = React.useRef(new Set<string>());
  /** a spend or mail prompt holds the video: it stays paused */
  const held = React.useCallback(() => !!openSpendRef.current || mailHeldRef.current, []);
  const [save, setSave] = React.useState<SaveState>({ status: "idle" });
  const saveRef = React.useRef(save);
  saveRef.current = save;
  const [, forceTick] = React.useState(0);

  const balance = start.ledger.balance - (session.phase === "aborted" ? 0 : spentInSession(session.spends));
  const balanceRef = React.useRef(balance);
  balanceRef.current = balance;
  // gaze over the player while a tracker is connected, focus + activity otherwise
  const attention = useAttentionSource(
    () => handle.container(),
    data.idleSec,
    () => (openSpendRef.current || openMailRef.current ? undefined : input.centreRegion?.()),
  );
  const adjustRef = React.useRef(input.adjustAttention);
  adjustRef.current = input.adjustAttention;
  const beforeEndRef = React.useRef(input.beforeEnd);
  beforeEndRef.current = input.beforeEnd;
  const pendingRef = React.useRef(input.pendingPrompts);
  pendingRef.current = input.pendingPrompts;
  const outlookRef = React.useRef(OUTLOOK_START);
  const baseRead = attention.read;
  const readAttention = React.useCallback(
    (nowMs: number): boolean => {
      const reading = baseRead(nowMs);
      const adjust = adjustRef.current;
      return adjust ? adjust(reading, nowMs) : reading.attending;
    },
    [baseRead],
  );

  const pauseVideo = React.useCallback(() => {
    if (!handle.paused()) handle.pause({ byPlugin: true });
  }, [handle]);
  const playVideo = React.useCallback(() => {
    if (handle.paused()) void handle.play();
  }, [handle]);

  const decideSpend = React.useCallback(
    (prompt: SpendPrompt, accepted: boolean, amount?: number) => {
      if (decidedRef.current.has(prompt.marker.id)) return;
      decidedRef.current.add(prompt.marker.id);
      const event: SpendEvent = {
        markerId: prompt.marker.id,
        amount: spendAmountFor(prompt, amount, balanceRef.current),
        at: handle.video() ? handle.currentTime() : prompt.window.start,
        accepted,
      };
      dispatch({ type: "spend", event });
      if (openSpendRef.current?.prompt.marker.id === prompt.marker.id) {
        // cleared right away, so the play event below isn't taken as playing over the prompt
        openSpendRef.current = undefined;
        setOpenSpend(undefined);
        if (accepted && !mailHeldRef.current) playVideo();
      }
    },
    [handle, playVideo],
  );

  const sendMail = React.useCallback(
    (prompt: MailPrompt) => {
      if (mailsDoneRef.current.has(prompt.marker.id)) return;
      mailsDoneRef.current.add(prompt.marker.id);
      dispatch({ type: "prompt", result: { markerId: prompt.marker.id, passed: true } });
      if (openMailRef.current?.marker.id !== prompt.marker.id) return;
      const wasHeld = mailHeldRef.current;
      // cleared right away, so the play event below isn't taken as playing over the draft
      openMailRef.current = undefined;
      mailHeldRef.current = false;
      setOpenMail(undefined);
      setMailHeld(false);
      if (wasHeld && !openSpendRef.current) playVideo();
    },
    [playVideo],
  );

  // the session clock: attention, video time, spend and mail prompts
  React.useEffect(() => {
    const id = window.setInterval(() => {
      const s = sessionRef.current;
      if (isTerminal(s) || !handle.video()) return;
      const nowMs = Date.now();
      const att = readAttention(nowMs);
      const playing = !handle.paused() && !handle.ended();
      const audible = !handle.muted() && handle.volume() > 0;
      const t = handle.currentTime();
      dispatch({ type: "tick", nowMs, videoTime: t, attending: att, playing, audible });
      setVideoTime(t);
      setFurthest((f) => Math.max(f, t));
      forceTick((n) => (n + 1) % 1_000_000);

      // decidedRef also holds decisions the reducer hasn't rendered yet
      const decided = [...decidedRef.current].map((markerId) => ({ markerId, amount: 0, at: 0, accepted: false }));
      const open = openSpendRef.current;
      for (const p of missedSpends(spends, decided, t)) decideSpend(p, false);
      if (open) {
        if (nowMs >= open.deadlineMs) decideSpend(open.prompt, false);
      } else {
        const p = pendingSpend(spends, decided, t);
        if (p) {
          const opened = { prompt: p, deadlineMs: spendDeadlineMs(p, nowMs) };
          openSpendRef.current = opened;
          setOpenSpend(opened);
          pauseVideo();
        }
      }

      let mail = openMailRef.current;
      if (!mail) {
        mail = nextMail(mails, mailsDoneRef.current, t);
        if (mail) {
          openMailRef.current = mail;
          setOpenMail(mail);
        }
      }
      if (mail && !mailHeldRef.current) {
        const d = handle.duration();
        if (t >= mailHoldAt(mail, Number.isFinite(d) && d > 0 ? d : scene.durationSec)) {
          mailHeldRef.current = true;
          setMailHeld(true);
          pauseVideo();
        }
      }

      // how it is going, and whether it can still pass (the state with this tick in it)
      const now = sessionRef.current;
      if (isTerminal(now)) return;
      const d = handle.duration();
      const pending = pendingRef.current?.() ?? [];
      for (const m of mails) {
        if (!mailsDoneRef.current.has(m.marker.id)) {
          pending.push({ markerId: m.marker.id, start: m.window.start, open: false, checkable: true, sure: true });
        }
      }
      const outlook = sessionOutlook(now, { pending, durationSec: d, loop: exposureOnly });
      const blocked = !!openSpendRef.current || !!openMailRef.current || answeringPrompt(pending);
      const watch = watchOutlook(outlookRef.current, outlook, nowMs, blocked);
      outlookRef.current = watch;
      // test mode can seek back and win time again, and is there to try every check: it only says so
      if (watch.stop && writer) dispatch({ type: "abort", reason: watch.stop, nowMs, early: true });
    }, TICK_MS);
    return () => window.clearInterval(id);
  }, [handle, readAttention, spends, decideSpend, mails, scene, pauseVideo, exposureOnly, writer]);

  // the session stays aborted, so from here on every event is ignored and
  // locks, checks, camera and microphone stay released
  const keepWatching = React.useCallback(() => {
    const s = sessionRef.current;
    if (!s.early || s.unscored) return;
    dispatch({ type: "keepWatching" });
    playVideo();
  }, [playVideo]);

  // the session asks to pause (inattention) or resume
  React.useEffect(() => {
    const req = playerRequest(session, handle.paused(), held());
    if (req === "pause") pauseVideo();
    else if (req === "play") playVideo();
  }, [session, handle, held, pauseVideo, playVideo]);

  // finished: stop the video; a completed session is committed once
  const committing = React.useRef(false);
  const commit = React.useCallback(
    async (prepared?: SessionCommit) => {
      setSave({ status: "saving" });
      const result = await finishComplete({
        writer,
        prepared,
        reload,
        settle,
        build: () =>
          buildCommit(
            sessionRef.current,
            scene,
            policy,
            start.streak,
            start.ledger,
            new Date().toISOString(),
            data.dailyEarnCap !== undefined ? { dailyCap: data.dailyEarnCap, dayStartHour: data.dayStartHour } : undefined,
          ),
      });
      setSave(result);
    },
    [writer, data.dailyEarnCap, data.dayStartHour, scene, policy, start, reload, settle],
  );
  React.useEffect(() => {
    if (!isTerminal(session)) return;
    pauseVideo();
    setOpenSpend(undefined);
    setOpenMail(undefined);
    setMailHeld(false);
    if (session.phase === "complete" && !committing.current) {
      committing.current = true;
      void commit();
    }
  }, [session.phase, pauseVideo, commit]);

  /**
   * Stopping a loop saves its exposure. Once the stored total reaches the
   * target the loop also counts as complete (ended -> commit).
   */
  const saveLoop = React.useCallback(async (): Promise<"saved" | "completed" | "failed"> => {
    pauseVideo();
    const s = sessionRef.current;
    const exposureSec = s.exposureSec;
    setSave({ status: "saving" });
    let stored: "stored" | "skipped";
    try {
      stored = await storeExposure(writer, scene.id, exposureTotal(s));
    } catch (err) {
      setSave({ status: "error", error: errorText(err) });
      return "failed";
    }
    if (exposureTotal(s) >= exposureTarget(s) && !isTerminal(s)) {
      dispatch({ type: "ended", nowMs: Date.now() });
      return "completed";
    }
    if (stored === "skipped") {
      setSave({ status: "preview", exposureSec });
      return "saved";
    }
    await reload();
    setSave({ status: "saved", exposureSec });
    return "saved";
  }, [writer, scene, pauseVideo, reload]);

  const stop = React.useCallback(() => {
    const s = sessionRef.current;
    if (isTerminal(s) || saveRef.current.status !== "idle") return;
    if (exposureOnly) {
      void saveLoop();
      return;
    }
    pauseVideo();
    dispatch({ type: "abort", reason: "user", nowMs: Date.now() });
  }, [exposureOnly, saveLoop, pauseVideo]);

  // Esc stops, unless the viewer is typing somewhere
  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      stop();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [stop]);

  // leaving the page with unsaved loop minutes saves them (best effort); a
  // watched clip left mid-way simply didn't happen
  const reloadRef = React.useRef(reload);
  reloadRef.current = reload;
  React.useEffect(
    () => () => {
      const s = sessionRef.current;
      if (!writer || !exposureOnly || !loopWorthSaving(s, saveRef.current.status === "idle")) return;
      // the shared play data cache is refreshed even after unmount, so the
      // next session starts from the stored total
      void storeExposure(writer, s.sceneId, exposureTotal(s))
        .then(() => reloadRef.current())
        .catch(() => undefined);
    },
    [writer, exposureOnly],
  );

  // --- player events ---
  React.useEffect(() => {
    const offPlay = handle.onEvent("play", () => {
      if (held()) {
        // played during a spend prompt or a held mail draft: it has to be answered first
        pauseVideo();
        return;
      }
      if (!isTerminal(sessionRef.current)) dispatch({ type: "play", nowMs: Date.now() });
    });
    const offPause = handle.onPause((cause) => {
      if (!isViewerPause(cause, sessionRef.current, held())) return;
      dispatch({ type: "pauseByUser", nowMs: Date.now() });
    });
    const offEnded = handle.onEvent("ended", () => {
      if (isTerminal(sessionRef.current)) return;
      if (exposureOnly) {
        // stash didn't loop it (longer than its maximum loop duration): start over
        try {
          handle.player()?.currentTime(0);
        } catch {
          // no player: nothing to restart
        }
        void handle.play();
        return;
      }
      beforeEndRef.current?.();
      const d = handle.duration();
      const end = Number.isFinite(d) && d > 0 ? d : handle.currentTime() || scene.durationSec;
      for (const p of spends) if (!decidedRef.current.has(p.marker.id) && p.window.start < end) decideSpend(p, false);
      for (const p of mails) {
        if (mailsDoneRef.current.has(p.marker.id) || p.window.start >= end) continue;
        mailsDoneRef.current.add(p.marker.id);
        dispatch({ type: "prompt", result: { markerId: p.marker.id, passed: false } });
      }
      dispatch({ type: "ended", nowMs: Date.now() });
    });
    const onDuration = () => {
      const d = handle.duration();
      if (Number.isFinite(d) && d > 0) setDuration(d);
    };
    const offMeta = handle.onEvent("loadedmetadata", onDuration);
    const offDur = handle.onEvent("durationchange", onDuration);
    onDuration();
    return () => {
      offPlay();
      offPause();
      offEnded();
      offMeta();
      offDur();
    };
  }, [handle, exposureOnly, scene, spends, mails, decideSpend, held, pauseVideo]);

  const reportPrompt = React.useCallback((result: PromptResult) => dispatch({ type: "prompt", result }), []);
  const reportTrack = React.useCallback((score: number) => dispatch({ type: "track", score }), []);
  // the session's own seeks (prompt replays) pass the seek lock
  const seek = React.useCallback((sec: number) => seekByPlugin(handle, sec), [handle]);

  return {
    start,
    scene,
    policy,
    exposureOnly,
    persists: writer !== undefined,
    saveGazeRegions: input.pass ? undefined : writer?.saveGazeRegions,
    session,
    outlook: outlookRef.current.shown,
    keepWatching,
    balance,
    attention,
    spends,
    prompts,
    openSpend,
    decideSpend,
    openMail,
    mailHeld,
    sendMail,
    save,
    stop,
    retrySave: () => void commit(save.status === "error" ? save.commit : undefined),
    retryLoopSave: () => void saveLoop(),
    reportPrompt,
    reportTrack,
    seek,
    videoTime,
    furthest,
    durationSec: duration > 0 ? duration : scene.durationSec,
  };
}
