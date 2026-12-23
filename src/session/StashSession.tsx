// The Skilltree session UI over stash's scene player, rendered by
// registerStashPlayerPatch inside the player's OverlayHost:
// - SkilltreeStashOverlay: finds the scene in the tree (the shared,
//   cached play data, so coming from the choice screen doesn't reload) and
//   holds playback while the library loads; clips outside the tree get a
//   clear message and no session.
// - Test mode (skilltree=test / test-loop, ctx.test): any scene runs a
//   session. One outside the cached library is loaded on demand
//   (loadSceneById: the library's fields and mapping, so its policy comes
//   from its tags and the loaded policy tags as usual). Everything runs -
//   camera gate, presence, prompt checks, track guide, snap flashes, pause
//   and speed locks - but the session gets persist: false, so it has no
//   writer (./writes.ts) and its end is a preview. The top bar shows TEST.
// - SessionOverlay: one session (useSkilltreeSession) with a compact top
//   banner (state, notices, coins, score chip -> how the clip is going and
//   the sensors panel, Stop), the
//   overlays, a slim timeline above the control bar, the gaze dot, snap
//   flashes and the gaze callout. The pause lock follows the policy.
//   Opt-in: the viewer's own camera as a picture-in-picture (CameraPip).
// - Live checks (src/checks) and the track rule (src/player/useTrack.ts),
//   decisions in ./checksWiring.ts: the camera gate before the session when
//   the webcam is required, then the mic gate for clips with repeat prompts
//   (speech recognition on), presence AND gaze as the tick's attention (an
//   active gaze prompt replaces the gaze-on-video target: "close your eyes"
//   pauses while the eyes are open), prompt checks on the video clock, the
//   distance-sensor guide over the video and its score fed to the session.
// - Gaze regions (src/checks/useGazeRegions.ts): with an eye tracker, the
//   time the gaze spends on each body region of the person in the clip,
//   shown in the summary and added to the clip's performers once saved.
// - Ranked clips (not exposure loops) go fullscreen on arrival while the
//   Watch click still counts as a user activation (../stashplayer/autoFullscreen.ts).
// - A clip that can't pass any more stops early (useSkilltreeSession) with a
//   choice. Keep watching leaves the session aborted, so everything below that
//   hangs on `finished` (camera, microphone, checks, locks, nudges, HUD Stop)
//   stays off; only the "Not counted" bar is left.
// Resources: the webcam is reference counted by the checks module and turns
// off ~1 s after the session ends or the overlay unmounts (leaving the scene
// page); usePromptChecks frees the microphone and the speech / vision models
// when the session ends or unmounts; the distance sensor stays connected
// (shared across pages), only this clip's subscription ends.
import type { ReactNode } from "react";
import type { SceneInput } from "../core/types.ts";
import { CameraGate, useCameraPermission } from "../checks/CameraGate.tsx";
import { detectVrHeadset } from "../checks/headset.ts";
import { ChecksSensorRows } from "../checks/ChecksSensorRows.tsx";
import { MicGate } from "../checks/MicGate.tsx";
import { PromptBanner } from "../checks/PromptBanner.tsx";
import { checksSettings, parseBool } from "../checks/settings.ts";
import { useGazeRegions } from "../checks/useGazeRegions.ts";
import { usePromptChecks, type PromptChecks } from "../checks/usePromptChecks.ts";
import { useViewerPresence, type ViewerPresence } from "../checks/useViewerPresence.ts";
import { useXRViewer } from "../checks/useXRViewer.ts";
import { isTerminal } from "../play/index.ts";
import { router } from "../player/api.ts";
import { CoinIcon, PLAY_ROUTE } from "../player/common.tsx";
import { FlashOverlay } from "../player/FlashOverlay.tsx";
import { formatCoins, formatCountdown } from "../player/format.ts";
import { spendAmountFor, spentInSession } from "../player/markers.ts";
import { mailHoldAt } from "../player/mail.ts";
import { GazeDot } from "../player/GazeDot.tsx";
import { SensorsPanel } from "../player/SensorsPanel.tsx";
import { eyesClosedDimOpacity } from "../player/flash.ts";
import { FocusBlur } from "../player/FocusBlur.tsx";
import { focusBlurPx, wantsFocusBlur } from "../player/focusBlur.ts";
import { trackGlowIntensity } from "../player/trackView.ts";
import {
  createNudgeTimer,
  gainFromMismatch,
  gazeNotFollowed,
  onUnlessOff,
  sendToyGain,
  sendToyNudge,
  TRACK_NUDGE_MISMATCH,
} from "../integrations/toysync.ts";
import { spiralBox, spiralCentreRegion, wantsSpiralCentre } from "../integrations/spiralviz.ts";
import { SPIRAL_CENTRE_TEXT } from "../player/gazeView.ts";
import { SensorStatusChip } from "../player/SensorStatusChip.tsx";
import { TrackGuide } from "../player/TrackGuide.tsx";
import { loadShowCamera, saveShowCamera } from "../player/storage.ts";
import { usePlayData, type PlayActions, type PlayData } from "../player/usePlayData.ts";
import { useSnapEvents, useSnapFlashIntensity } from "../player/useSnapEvents.ts";
import { useTrackSession, type TrackHandle } from "../player/useTrack.ts";
import { phaseView, previousExposure } from "../player/view.ts";
import { OverlayInteractive } from "../stashplayer/OverlayHost.tsx";
import type { StashPlayerContext } from "../stashplayer/patch.tsx";
import { lockUserPause } from "../stashplayer/pauseLock.ts";
import { enterFullscreen, wantsAutoFullscreen } from "../stashplayer/autoFullscreen.ts";
import { lockPlaybackRate } from "../stashplayer/rateLock.ts";
import { lockSeeking } from "../stashplayer/seekLock.ts";
import { lockSkipButtons } from "../stashplayer/skipLock.ts";
import type { VideoHandle } from "../stashplayer/videoHandle.ts";
import { usePluginSettings } from "../ui/pluginApi.ts";
import { loadSceneById } from "../stash/testSearch.ts";
import type { StashClient } from "../stash/client.ts";
import {
  attentionTexts,
  calloutText,
  clipNeedsMic,
  eyesClosedLift,
  needsCameraGate,
  pendingPrompts,
  presenceWanted,
  webcamRequiredHere,
  sessionAdjuster,
  sessionAttending,
  TRACK_REPORT_MS,
  trackScoreToReport,
} from "./checksWiring.ts";
import { bannerNotice, findTreeScene, ruleResults, scoreChipView, viewPauseCause, wantsPauseLock } from "./controller.ts";
import { CameraPip } from "./CameraPip.tsx";
import { GazeCallout, useGazeCallout } from "./GazeCallout.tsx";
import { GazeRegionsSummary, usePerformerRegions } from "./GazeRegionsSummary.tsx";
import { MailDraft } from "./MailDraft.tsx";
import { calloutAim } from "./gazeCallout.ts";
import {
  AbortedOverlay,
  CompleteSummary,
  EarlyStopOverlay,
  InattentionOverlay,
  LoopSaved,
  NotCountedBar,
  PunishmentDone,
  SpendDialog,
  TEST_NOT_SAVED,
  type FailNote,
} from "./overlays.tsx";
import { PunishBlocked, PunishBroken, usePunishGate, useVideoBroken } from "./PunishGate.tsx";
import { CountsWhen, ScoreChip, SlimTimeline, useRecentChange, useRecentHint } from "./panels.tsx";
import { useSkilltreeSession } from "./useSkilltreeSession.ts";
import { bannerViews } from "../checks/wording.ts";
import { abortReasonText, earlyStopText } from "../player/view.ts";
import { policyForScene } from "../play/policy.ts";
import type { WatchPolicy } from "../play/types.ts";
import { countsAsFail, punishAttempt, type PunishState } from "../play/punishments.ts";
import { failText, PUNISH_LABEL } from "../player/punishView.ts";
import type { HudAction } from "../xr/hud.ts";
import { sessionHudModel } from "../xr/hudModel.ts";
import { canWatchInXR, useStashXR, useXRFocus, XRWatchButtons } from "../xr/useXRWatch.tsx";

/** how long the top bar says what a spiral asks for, once it starts */
const SPIRAL_HINT_MS = 8000;

/** the root of everything we draw inside the player (scopes the play CSS) */
export function Root(props: { children?: ReactNode }) {
  return <div className="skilltree-play stp-sp">{props.children}</div>;
}

export function Notice(props: { tone?: "warning" | "error"; children?: ReactNode; interactive?: boolean }) {
  const cls = `stp-sp-message${props.tone ? ` is-${props.tone}` : ""}`;
  if (props.interactive) return <OverlayInteractive className={cls}>{props.children}</OverlayInteractive>;
  return (
    <div className={cls} role="status">
      {props.children}
    </div>
  );
}

type OnDemandScene =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; scene: SceneInput }
  | { status: "missing" }
  | { status: "error"; error: string };

/** test mode: a scene outside the library, loaded from stash when `sceneId` is set */
function useOnDemandScene(client: StashClient | undefined, sceneId: string | undefined): { state: OnDemandScene; retry: () => void } {
  const [state, setState] = React.useState<OnDemandScene>({ status: "idle" });
  const [attempt, setAttempt] = React.useState(0);
  React.useEffect(() => {
    if (!client || sceneId === undefined) {
      setState({ status: "idle" });
      return;
    }
    let live = true;
    setState({ status: "loading" });
    loadSceneById(client, sceneId).then(
      (scene) => {
        if (live) setState(scene ? { status: "ready", scene } : { status: "missing" });
      },
      (err: unknown) => {
        if (live) setState({ status: "error", error: err instanceof Error ? err.message : String(err) });
      },
    );
    return () => {
      live = false;
    };
  }, [client, sceneId, attempt]);
  return { state, retry: React.useCallback(() => setAttempt((n) => n + 1), []) };
}

/**
 * Clips start fullscreen while the Watch click still counts (the gate shows in
 * it too). Not in a headset that can watch through stash-webxr: "Watch in VR /
 * AR" is the way there.
 */
export function useAutoFullscreen(ctx: StashPlayerContext): void {
  const { handle } = ctx;
  const setting = parseBool(usePluginSettings().autoFullscreen, true);
  const wanted = !(detectVrHeadset() && canWatchInXR(window.stashXR)) && wantsAutoFullscreen(ctx, setting);
  const tried = React.useRef(false);
  React.useEffect(() => {
    if (!wanted || tried.current) return;
    tried.current = true;
    void enterFullscreen(handle);
  }, [handle, wanted]);
}

export function SkilltreeStashOverlay(props: { ctx: StashPlayerContext }) {
  const { handle, sceneId, test, punishment } = props.ctx;
  const { state, reload, settle, punish } = usePlayData();
  const [attempt, setAttempt] = React.useState(0);
  const [dismissed, setDismissed] = React.useState(false);
  const pluginSettings = usePluginSettings();
  // the camera gate: only when the webcam is required (default); playback is
  // held until a person is in view of the running camera
  const checkSettings = checksSettings(pluginSettings);
  // a VR headset has no camera facing the viewer: no gate there
  const webcamRequired = webcamRequiredHere(checkSettings.webcamRequired, detectVrHeadset());
  useAutoFullscreen(props.ctx);
  const [gatePassed, setGatePassed] = React.useState(false);
  // then the mic gate, for clips with repeat prompts
  const [micPassed, setMicPassed] = React.useState(false);
  const treeScene = state.status === "ready" ? findTreeScene(state.data, sceneId) : undefined;
  // an open punishment video comes before everything else
  const punishGate = usePunishGate(state.status === "ready" ? state.data : undefined, {
    sceneId,
    punishment,
    attempt,
    check: punish.check,
  });
  const allowed = punishGate.status === "open";
  // drawn right after failing this very clip: the player is still where it stopped
  React.useEffect(() => {
    if (!punishment || !(handle.currentTime() > 1)) return;
    try {
      handle.player()?.currentTime(0);
    } catch {
      // no player: the session starts wherever the video is
    }
  }, [handle, punishment]);
  const broken = useVideoBroken(handle, punishment && allowed);
  // test mode and punishments: any scene; one outside the library is loaded on demand
  const onDemand = useOnDemandScene(
    state.status === "ready" ? state.data.client : undefined,
    (test || punishment) && state.status === "ready" && !treeScene ? sceneId : undefined,
  );
  const found = treeScene ?? (onDemand.state.status === "ready" ? onDemand.state.scene : undefined);
  // the punishment is judged by the clip's own rules, however often it failed
  const tried =
    punishment && found && state.status === "ready" && punishGate.status === "open"
      ? punishAttempt(found, policyForScene(found, state.data.policyTags))
      : undefined;
  const scene = tried?.scene ?? found;
  const gate = !!scene && allowed && needsCameraGate(webcamRequired, gatePassed);
  const micGate = !!scene && allowed && !gate && !micPassed && clipNeedsMic(scene.markers, checkSettings);
  const sceneLoading = (test || punishment) && !scene && (onDemand.state.status === "loading" || onDemand.state.status === "idle");
  const waiting = state.status === "loading" || !allowed || sceneLoading || gate || micGate;

  // the session can't watch yet: hold playback until the library (and the gates) are there
  React.useEffect(() => {
    if (!waiting) return;
    let held = false;
    const hold = () => {
      if (handle.paused()) return;
      held = true;
      handle.pause({ byPlugin: true });
    };
    hold();
    const off = handle.onEvent("play", hold);
    return () => {
      off();
      if (held) void handle.play();
    };
  }, [handle, waiting]);

  const retry = React.useCallback(() => {
    try {
      handle.player()?.currentTime(0);
    } catch {
      // no player: the new session starts wherever the video is
    }
    // the ended session turned the camera off: the gate checks it again
    setGatePassed(false);
    setMicPassed(false);
    setAttempt((n) => n + 1);
  }, [handle]);

  if (state.status === "loading") {
    return (
      <Root>
        <Notice>
          <span className="spinner-border spinner-border-sm mr-2" aria-hidden="true" />
          Skilltree: {state.message}
        </Notice>
      </Root>
    );
  }
  if (state.status === "error") {
    return (
      <Root>
        <Notice tone="error" interactive>
          <span role="alert">Skilltree could not load the library: {state.error}</span>
          <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={() => void reload()}>
            Retry
          </button>
        </Notice>
      </Root>
    );
  }
  if (punishGate.status === "checking") {
    return (
      <Root>
        <Notice>
          <span className="spinner-border spinner-border-sm mr-2" aria-hidden="true" />
          Skilltree: getting ready…
        </Notice>
      </Root>
    );
  }
  if (punishGate.status !== "open") {
    return (
      <Root>
        <PunishBlocked gate={punishGate} />
      </Root>
    );
  }
  if (broken) {
    return (
      <Root>
        <PunishBroken onRedraw={() => punish.redraw(state.data, sceneId)} />
      </Root>
    );
  }
  if (!scene && (test || punishment)) {
    if (onDemand.state.status === "error" || onDemand.state.status === "missing") {
      return (
        <Root>
          <Notice tone="error" interactive>
            <span role="alert">
              {test && <span className="stp-test-tag">TEST</span>}{" "}
              {onDemand.state.status === "error"
                ? `Skilltree could not load the scene: ${onDemand.state.error}`
                : "Stash has no scene with this id."}
            </span>
            {onDemand.state.status === "error" && (
              <button type="button" className="stp-btn stp-btn-outline stp-btn-sm" onClick={onDemand.retry}>
                Retry
              </button>
            )}
          </Notice>
        </Root>
      );
    }
    return (
      <Root>
        <Notice>
          <span className="spinner-border spinner-border-sm mr-2" aria-hidden="true" />
          {test && <span className="stp-test-tag">TEST</span>} Skilltree: loading the scene…
        </Notice>
      </Root>
    );
  }
  if (!scene) {
    if (dismissed) return null;
    return (
      <Root>
        <NotInTree onDismiss={() => setDismissed(true)} />
      </Root>
    );
  }
  if (gate) {
    // takes its own clicks (.stc-gate sets pointer-events: auto)
    return (
      <Root>
        <CameraGate required onReady={() => setGatePassed(true)} />
      </Root>
    );
  }
  if (micGate) {
    return (
      <Root>
        <MicGate onReady={() => setMicPassed(true)} />
      </Root>
    );
  }
  return (
    <Root>
      <SessionOverlay
        key={`${scene.id}#${attempt}`}
        handle={handle}
        scene={scene}
        data={state.data}
        reload={reload}
        settle={settle}
        onRetry={retry}
        test={test}
        policy={tried?.policy}
        onFail={() => (punishment ? punish.check(state.data) : punish.fail(state.data, sceneId))}
        pass={punishment ? () => punish.pass(sceneId) : undefined}
      />
    </Root>
  );
}

function NotInTree(props: { onDismiss: () => void }) {
  const { Link } = router();
  return (
    <Notice tone="warning" interactive>
      <span role="alert">
        <span className="stp-strong">This clip isn’t part of the tree.</span> It plays as usual; nothing is tracked or saved.
      </span>
      <Link to={PLAY_ROUTE} className="stp-btn stp-btn-orange stp-btn-sm">
        Back to choices
      </Link>
      <button type="button" className="stp-sp-close" onClick={props.onDismiss} aria-label="Dismiss">
        ×
      </button>
    </Notice>
  );
}

type PunishFail = () => Promise<PunishState | undefined>;

/** a punishment changes nothing in the library */
const NO_RELOAD = async () => undefined;

function SessionOverlay(props: {
  handle: VideoHandle;
  scene: SceneInput;
  data: PlayData;
  reload: () => Promise<void>;
  settle: PlayActions["settle"];
  onRetry: () => void;
  /** test mode: the session runs without a writer (persist: false) */
  test: boolean;
  /** a punishment video: the rules of this try; default the clip's own */
  policy?: WatchPolicy;
  /** a rule ended this attempt; gives the punishment state after it */
  onFail: PunishFail;
  /** a punishment video: it was passed. Nothing else is written then. */
  pass?: () => Promise<unknown>;
}) {
  const { handle, data, test } = props;
  const punishment = props.pass !== undefined;
  const rawSettings = usePluginSettings();
  const settings = checksSettings(rawSettings);
  const headset = detectVrHeadset();
  const required = webcamRequiredHere(settings.webcamRequired, headset);
  const permission = useCameraPermission();

  // the session reads these on its ticks and at the clip's end; they are
  // created after it (they depend on its phase and callbacks)
  const viewerRef = React.useRef<ViewerPresence | undefined>(undefined);
  const checksRef = React.useRef<PromptChecks | undefined>(undefined);
  const trackRef = React.useRef<TrackHandle | undefined>(undefined);
  const requiredRef = React.useRef(required);
  requiredRef.current = required;
  // what replaces the gaze on the video: nothing to look at while the eyes
  // are to be closed, else the leading gaze prompt
  const gazeVerdict = React.useCallback(() => {
    const c = checksRef.current;
    return c && (eyesClosedLift(c.specs, c.videoTime()) ?? c.promptAttention());
  }, []);
  const adjustAttention = React.useMemo(
    () =>
      sessionAdjuster(() => ({
        presence: viewerRef.current?.present(),
        required: requiredRef.current,
        prompt: gazeVerdict(),
      })),
    [gazeVerdict],
  );
  const lastTrackRef = React.useRef<number | undefined>(undefined);
  const reportTrackRef = React.useRef<(score: number) => void>(() => undefined);
  const flushTrack = React.useCallback(() => {
    const score = trackScoreToReport(trackRef.current, lastTrackRef.current);
    if (score === undefined) return;
    lastTrackRef.current = score;
    reportTrackRef.current(score);
  }, []);
  // the clip ended: open prompt windows report, the final track score goes in
  const beforeEnd = React.useCallback(() => {
    checksRef.current?.finish();
    flushTrack();
  }, [flushTrack]);

  // a spiral over the player (Spiral Visualizer): the gaze has to stay at its
  // centre. Not in track clips, where the viewer follows the guide.
  const centreRegion = React.useCallback(() => {
    if (trackRef.current) return undefined;
    const viz = window.stashSpiralViz;
    const specs = checksRef.current?.specs ?? [];
    if (!wantsSpiralCentre({ viz, sceneId: props.scene.id, specs, videoTime: handle.currentTime() })) return undefined;
    const box = spiralBox(handle.container(), handle.video());
    return box && spiralCentreRegion(box);
  }, [handle, props.scene.id]);

  const s = useSkilltreeSession({
    scene: props.scene,
    handle,
    data,
    reload: punishment ? NO_RELOAD : props.reload,
    settle: punishment ? undefined : props.settle,
    ...(props.policy ? { policy: props.policy } : {}),
    ...(props.pass ? { pass: props.pass } : {}),
    adjustAttention,
    beforeEnd,
    centreRegion,
    pendingPrompts: () => {
      const c = checksRef.current;
      return c ? pendingPrompts(c.progress(), c.uncheckable) : [];
    },
    persist: !test,
  });
  const { session, policy, scene, openSpend, openMail, attention, exposureOnly } = s;
  reportTrackRef.current = s.reportTrack;
  const finished = isTerminal(session);
  // stopped early and watched on: a plain viewing from here
  const unscored = !!session.unscored;
  const snaps = useSnapEvents(scene.id, scene.interactive);
  const flashIntensity = useSnapFlashIntensity();
  const [panelOpen, setPanelOpen] = React.useState(false);
  const [showCamera, setShowCameraState] = React.useState(loadShowCamera);
  const setShowCamera = React.useCallback((on: boolean) => {
    setShowCameraState(on);
    saveShowCamera(on);
  }, []);

  // watched clips can't be paused by the viewer while the session runs; loops can
  const lock = wantsPauseLock(policy, session.phase);
  React.useEffect(() => (lock ? lockUserPause(handle) : undefined), [handle, lock]);
  // ranked play runs at 1x: a faster clip would ask for less attention
  React.useEffect(() => (unscored ? undefined : lockPlaybackRate(handle)), [handle, unscored]);
  // ranked play can't seek while it runs; test mode can, to try checks out of order
  const seekLocked = !test && !finished;
  React.useEffect(() => (seekLocked ? lockSeeking(handle) : undefined), [handle, seekLocked]);
  // no next/previous video buttons in any session, test mode and loops included;
  // a loop stopped short of its target saves without a terminal phase
  const skipLocked = !finished && s.save.status === "idle";
  React.useEffect(() => (skipLocked ? lockSkipButtons(handle) : undefined), [handle, skipLocked]);

  const getContainer = React.useCallback(() => handle.container(), [handle]);
  const getVideoTime = React.useCallback(() => (handle.video() ? handle.currentTime() : undefined), [handle]);
  const getVideo = React.useCallback(() => handle.video(), [handle]);

  // --- checks: webcam presence + prompt checks ---
  const viewer = useViewerPresence({ enabled: presenceWanted({ required, permission, finished, headset }) });
  viewerRef.current = viewer;
  // the required camera went away: failing for that isn't the viewer's fault
  const cameraRef = React.useRef({ seen: false, lost: false });
  if (required && !finished) {
    if (viewer.state === "on") cameraRef.current.seen = true;
    else if (cameraRef.current.seen || viewer.state === "error") cameraRef.current.lost = true;
  }
  const [failNote, setFailNote] = React.useState<FailNote | undefined>(undefined);
  const wouldFail = (reason: typeof session.abortReason) => s.persists && countsAsFail(reason, { loop: exposureOnly, cameraLost: cameraRef.current.lost });
  const failed = session.phase === "aborted" && wouldFail(session.abortReason);
  const failCounted = React.useRef(false);
  React.useEffect(() => {
    if (!failed || !data.punish || failCounted.current) return;
    failCounted.current = true;
    const { after } = data.punish;
    setFailNote({ saving: true });
    props.onFail().then(
      (state) =>
        setFailNote(
          state && {
            text: failText(state, after, punishment),
            ...(!punishment && state.sceneId !== undefined ? { punishment: state.sceneId } : {}),
          },
        ),
      (err: unknown) => setFailNote({ text: `This attempt could not be counted: ${err instanceof Error ? err.message : String(err)}` }),
    );
  }, [failed]);
  // watching on would be another way past a punishment
  const mayWatchOn = !punishment && failNote?.punishment === undefined && !failNote?.saving;
  // where the gaze lands on the person: counted while the clip plays in front
  const readingRef = React.useRef(attention.reading);
  readingRef.current = attention.reading;
  const regionsCounting = React.useCallback(
    () => !handle.paused() && !handle.ended() && !readingRef.current.background,
    [handle],
  );
  const regions = useGazeRegions({
    enabled: settings.videoAnalysis && settings.gazeRegions && !finished,
    getVideoTime,
    getVideo,
    counting: regionsCounting,
  });
  // in a headset: WebXR hand tracking from stash-webxr's session stands in
  // for the webcam on action prompts while it runs (listening only)
  const xr = useXRViewer({ enabled: settings.promptsEnabled && !finished });
  // no getVideoBox: the hook measures the <video> itself
  const checks = usePromptChecks({
    scene,
    performerNames: scene.performerIds.flatMap((id) => data.graph.performers.get(id)?.name ?? []),
    enabled: settings.promptsEnabled && !finished,
    getVideoTime,
    getVideo,
    viewer,
    xr,
    onResult: s.reportPrompt,
    onSeek: s.seek,
    onPersonFrame: regions.feedPerson,
  });
  checksRef.current = checks;
  const performerRegions = usePerformerRegions({
    ended: s.save.status === "saved" || s.save.status === "preview",
    seconds: regions.seconds,
    save: s.saveGazeRegions,
    reload: props.reload,
    performerIds: scene.performerIds,
  });
  const regionsSummary: ReactNode = <GazeRegionsSummary state={performerRegions} performers={data.graph.performers} />;

  // --- track: the distance-sensor guide and its score ---
  const runningRef = React.useRef(!finished);
  runningRef.current = !finished;
  const isPlaying = React.useCallback(() => runningRef.current && !handle.paused() && !handle.ended(), [handle]);
  const { track } = useTrackSession(scene.id, getVideoTime, {
    // only clips tagged with the track rule; a funscript alone isn't enough
    enabled: policy.rules.includes("track"),
    isPlaying,
  });
  trackRef.current = track;
  // Toy Sync (a separate plugin, if installed) runs the toys from the
  // script. During track clips their strength follows how well the viewer is
  // on target (gain), and staying far off sends a nudge (e-stim). The gain is
  // withdrawn when the clip ends or the overlay goes.
  const toyGate = onUnlessOff(rawSettings.toyGate) && track !== undefined && !finished;
  const nudgeTrack = onUnlessOff(rawSettings.nudgeTrack) && track !== undefined && !finished;
  const toyGateRef = React.useRef(toyGate);
  toyGateRef.current = toyGate;
  const lastGain = React.useRef<number | null>(null);
  const mismatchRef = React.useRef<number | undefined>(undefined);
  const onToyMatch = React.useCallback((mismatch: number | undefined) => {
    mismatchRef.current = mismatch;
    if (!toyGateRef.current) return;
    const gain = gainFromMismatch(mismatch);
    if (gain === lastGain.current) return;
    lastGain.current = gain;
    sendToyGain(gain);
  }, []);
  React.useEffect(() => {
    if (!toyGate) return;
    return () => {
      lastGain.current = null;
      sendToyGain(null);
    };
  }, [toyGate]);
  // only while scored (calibrated sensor sending): no sensor -> the track rule stays unscored
  React.useEffect(() => {
    if (!track || finished) return;
    const id = window.setInterval(flushTrack, TRACK_REPORT_MS);
    return () => window.clearInterval(id);
  }, [track, finished, flushTrack]);

  const presence = viewer.present();
  // the leading gaze prompt replaces the gaze-on-video target while active
  const prompt = checks.promptAttention();
  const dimOpacity = eyesClosedDimOpacity(rawSettings.eyesClosedDim);
  const dimOn = !finished && dimOpacity > 0 && prompt?.spec.target === "eyes_closed";
  const focusSpec = !finished && wantsFocusBlur(prompt?.spec) ? prompt?.spec : undefined;
  const verdict = gazeVerdict();
  const texts = attentionTexts(attention.reading, presence, required, verdict);
  const attendingNow = sessionAttending(attention.reading, presence, { required, prompt: verdict });

  // nudges (Toy Sync, e-stim): the gaze isn't followed, or the track is far
  // off, for a second - then every few seconds while it lasts. Only while the
  // clip runs or waits for the viewer's attention; never during a spend prompt
  // or while a mail draft is open (writing it is the task then, and a held
  // draft pauses the clip without changing the session's phase).
  const nudgeGaze = onUnlessOff(rawSettings.nudgeGaze) && !finished;
  const nudgeState = React.useRef({ reading: attention.reading, phase: session.phase, pausedBy: session.pausedBy, answering: !!openSpend || !!openMail });
  nudgeState.current = { reading: attention.reading, phase: session.phase, pausedBy: session.pausedBy, answering: !!openSpend || !!openMail };
  React.useEffect(() => {
    if (!nudgeGaze && !nudgeTrack) return;
    const gazeTimer = createNudgeTimer();
    const trackTimer = createNudgeTimer();
    const id = window.setInterval(() => {
      const now = performance.now();
      const st = nudgeState.current;
      const live =
        !st.answering && (st.phase === "playing" || st.phase === "grace" || (st.phase === "paused" && st.pausedBy === "inattention"));
      const gazeOff = live && gazeNotFollowed({ prompt: gazeVerdict(), reading: st.reading });
      if (nudgeGaze && gazeTimer.update(gazeOff, now)) sendToyNudge("gaze");
      const trackOff = live && st.phase !== "paused" && isPlaying() && (mismatchRef.current ?? 0) >= TRACK_NUDGE_MISMATCH;
      if (nudgeTrack && trackTimer.update(trackOff, now)) sendToyNudge("track");
    }, 250);
    return () => window.clearInterval(id);
  }, [nudgeGaze, nudgeTrack, isPlaying, gazeVerdict]);

  const hold = openSpend ? "spend" : s.mailHeld ? "mail" : undefined;
  const phase = phaseView(session.phase, policy, viewPauseCause(hold, session.pausedBy));
  const pauseAttemptRecent = useRecentChange(session.pauseAttempts, 4000);
  const [mailsSent, setMailsSent] = React.useState(0);
  const mailSentRecent = useRecentChange(mailsSent, 2500);
  const centre = !!attention.reading.centre;
  const spiralHint = useRecentHint(centre && session.phase === "playing", SPIRAL_HINT_MS);
  const notice = bannerNotice({
    phase: session.phase,
    held: hold !== undefined,
    pauseAttemptRecent,
    graceText: texts.grace,
    exposureOnly,
    test,
    ...(spiralHint && policy.rules.includes("attention") ? { hint: SPIRAL_CENTRE_TEXT } : {}),
  });
  const chip = scoreChipView(session, policy, attendingNow, finished ? undefined : s.outlook, test);

  const showInattention = session.phase === "paused" && session.pausedBy === "inattention" && !openSpend;
  const graceWarning = session.phase === "grace" && !openSpend;
  // during a gaze prompt the callout points at the target region (off_screen: no arrow; hidden for eyes_closed),
  // while a spiral runs at its centre
  const aim = prompt ? calloutAim(prompt.spec.target, checks.regionFor(prompt.spec)) : centre ? calloutAim("screen_center", centreRegion()) : "video";
  const callout = useGazeCallout(
    (showInattention || graceWarning) && aim !== "hide",
    getContainer,
    typeof aim === "object" ? aim : undefined,
  );
  const pauseText = texts.pause;
  const abortIn =
    session.pausedSinceMs !== undefined ? policy.abortSec - (Date.now() - session.pausedSinceMs) / 1000 : policy.abortSec;

  const promptBanner: ReactNode = checks.specs.length > 0 ? <PromptBanner checks={checks} /> : null;
  const sensorRows: ReactNode = <ChecksSensorRows viewer={viewer} status={checks.status} xr={xr.state} />;
  const cameraOn = viewer.state === "on";

  const stopLabel = exposureOnly && s.persists ? "Stop & save" : "Stop";
  // test mode: what decided the clip, for the summary and the aborted overlay
  const testResults = !s.persists && finished ? ruleResults(session, s.prompts.length) : undefined;
  const loopSaveShown = exposureOnly && s.save.status !== "idle" && session.phase !== "complete";

  // in a headset: stash-webxr shows this video in its focus mode and the HUD
  // under it (the page itself can't be seen in an immersive session)
  const stashXR = useStashXR();
  const canStop = !finished && s.save.status === "idle";
  const getHudModel = () =>
    sessionHudModel({
      test: !s.persists,
      phase: { label: phase.label, tone: phase.tone },
      ...(notice ? { notice } : {}),
      coins: formatCoins(s.balance),
      chip: { value: chip.value, label: chip.label, tone: chip.tone },
      ...(!finished && chip.risk ? { risk: { text: chip.risk, danger: chip.level === "danger" } } : {}),
      banners:
        checks.specs.length === 0
          ? []
          : bannerViews({
              progress: checks.progress(),
              videoTime: checks.videoTime(),
              nowMs: performance.now(),
              last: checks.lastResult(),
              uncheckable: checks.uncheckable,
            }),
      ...(showInattention
        ? {
            inattention: {
              title: pauseText.title,
              back: texts.back,
              abortInSec:
                session.pausedSinceMs !== undefined ? policy.abortSec - (Date.now() - session.pausedSinceMs) / 1000 : policy.abortSec,
            },
          }
        : {}),
      ...(graceWarning ? { grace: texts.grace } : {}),
      ...(openSpend && !finished
        ? {
            // a free spend in the headset: no number input there, it sends the dialog's default
            spend: {
              amount: formatCoins(spendAmountFor(openSpend.prompt, undefined, s.balance)),
              balanceAfter: formatCoins(s.balance - spendAmountFor(openSpend.prompt, undefined, s.balance)),
              leftSec: (openSpend.deadlineMs - Date.now()) / 1000,
              affordable: s.balance >= openSpend.prompt.amount,
            },
          }
        : {}),
      ...(openMail && !finished ? { mail: true } : {}),
      ...(session.phase === "aborted" && !unscored
        ? {
            aborted: {
              reason: [session.early ? earlyStopText(session.abortReason) : abortReasonText(session.abortReason), failNote?.text].filter(Boolean).join(" "),
              failed,
              ...(session.early ? { early: true, canKeep: mayWatchOn } : {}),
            },
          }
        : {}),
      ...(unscored ? { unscored: true } : {}),
      ...(session.phase === "complete" ? { complete: { title: punishment ? "You passed your punishment" : s.persists ? "Clip complete" : "Test complete" } } : {}),
      stopLabel,
      canStop,
      canRetry: failNote?.punishment === undefined && !failNote?.saving,
    });
  const onHudAction = (a: HudAction) => {
    if (a === "stop") {
      if (canStop) s.stop();
    } else if (a === "retry") props.onRetry();
    else if (a === "keep-watching") s.keepWatching();
    else if (openSpend && (a === "spend-accept" || a === "spend-decline")) s.decideSpend(openSpend.prompt, a === "spend-accept");
  };
  useXRFocus({ xr: stashXR, enabled: true, sceneId: scene.id, getVideo, getModel: getHudModel, onAction: onHudAction });

  return (
    <>
      {/* a light dim while an "eyes closed" prompt runs: the cue to close them, and what a peek sees */}
      <div
        className={`stp-sp-dim${dimOn ? " is-on" : ""}`}
        style={dimOn ? { opacity: dimOpacity } : undefined}
        aria-hidden="true"
      />
      {/* a gaze prompt on a region: everything around it blurs, more the longer the prompt runs */}
      <FocusBlur
        spec={focusSpec}
        regionFor={checks.regionFor}
        getVideoTime={getVideoTime}
        getVideo={getVideo}
        strength={focusBlurPx(rawSettings.focusBlur)}
      />
      <GazeDot getContainer={getContainer} />
      <FlashOverlay getContainer={getContainer} getVideoTime={getVideoTime} events={snaps} intensity={flashIntensity} />
      {!finished && track && (
        <TrackGuide
          getContainer={getContainer}
          getVideoTime={getVideoTime}
          track={track}
          glow={trackGlowIntensity(rawSettings.trackGlow)}
          {...(toyGate || nudgeTrack ? { onMatch: onToyMatch } : {})}
        />
      )}

      {unscored ? (
        <NotCountedBar onRetry={props.onRetry} />
      ) : (
        <div className={`stp-sp-top${notice?.tone === "warning" ? " is-alert" : ""}${notice ? " has-notice" : ""}${chip.risk ? " has-risk" : ""}`}>
          <div className="stp-sp-bar">
            {!s.persists && (
              <span className="stp-test-tag" title={`${TEST_NOT_SAVED}: every check runs, nothing is written`}>
                TEST
              </span>
            )}
            {punishment && (
              <span className="stp-punish-tag" title="Your punishment video: nothing else starts until you pass it">
                {PUNISH_LABEL}
              </span>
            )}
            <span className={`stp-sp-state stp-tone-${phase.tone}`} title={phase.hint}>
              <span className="stp-sp-state-dot" aria-hidden="true" />
              {phase.label}
            </span>
            {notice && (
              <span className={`stp-sp-notice is-${notice.tone}`} role="status">
                {notice.text}
              </span>
            )}
            <span className="stp-spacer" />
            <span className="stp-sp-coins" aria-label={`${formatCoins(s.balance)} stashcoins`}>
              <CoinIcon size={14} strokeWidth={2.4} />
              <span className="stp-mono">{formatCoins(s.balance)}</span>
            </span>
            <OverlayInteractive className="stp-sp-actions">
              {!finished && <XRWatchButtons xr={stashXR} />}
              {track && !finished && <SensorStatusChip onOpen={() => setPanelOpen(true)} />}
              <ScoreChip chip={chip} open={panelOpen} onToggle={() => setPanelOpen((o) => !o)} />
              <button
                type="button"
                className="stp-sp-stop"
                onClick={s.stop}
                disabled={finished || s.save.status !== "idle"}
                aria-keyshortcuts="Escape"
                title={`${stopLabel} (Esc)`}
              >
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" aria-hidden="true">
                  <rect x="5" y="5" width="14" height="14" rx="1" />
                </svg>
                <span>{stopLabel}</span>
                <span className="stp-sp-key">Esc</span>
              </button>
            </OverlayInteractive>
          </div>
          {panelOpen && (
            <OverlayInteractive className="stp-sp-panel">
              <div className="stp-sp-panel-head">
                <span className={`stp-strong stp-tone-${phase.tone}`}>{phase.label}</span>
                <button type="button" className="stp-sp-close" onClick={() => setPanelOpen(false)} aria-label="Close">
                  ×
                </button>
              </div>
              <p className="stp-small stp-muted stp-lh stp-sp-hint">{phase.hint}</p>
              <CountsWhen session={session} policy={policy} prompts={s.prompts.length} previousExposureSec={previousExposure(scene)} />
              <SensorsPanel
                reading={attention.reading}
                snapFlashes={flashIntensity > 0 ? snaps.length : 0}
                distanceSensor={policy.rules.includes("track")}
                track={track}
                strokeCamera={scene.markers.some((m) => m.check === "action" && (m.action === "stroking" || m.action === "hands_off"))}
              />
              {sensorRows}
              {cameraOn && (
                <label className="stp-toggle stp-small">
                  <input type="checkbox" checked={showCamera} onChange={(e) => setShowCamera(e.currentTarget.checked)} />
                  Show my camera
                </label>
              )}
            </OverlayInteractive>
          )}
        </div>
      )}

      {!finished && promptBanner && <div className="stp-sp-prompt">{promptBanner}</div>}
      {!finished && showCamera && cameraOn && <CameraPip viewer={viewer} onHide={() => setShowCamera(false)} />}

      {/* the callout has the countdown too: over a spiral it stays off the centre */}
      {showInattention && <InattentionOverlay fails={wouldFail("inattention-timeout")} text={pauseText} abortInSec={abortIn} compact={!!callout} countdown={!callout || (!callout.away && !centre)} />}
      {callout && (
        <GazeCallout state={callout} {...calloutText(texts, showInattention ? formatCountdown(abortIn) : undefined)} />
      )}

      {openMail && !finished && (
        <MailDraft
          key={openMail.marker.id}
          prompt={openMail}
          held={s.mailHeld}
          holdInSec={mailHoldAt(openMail, s.durationSec) - s.videoTime}
          camera={cameraOn ? viewer.stream() : null}
          onSend={() => {
            s.sendMail(openMail);
            setMailsSent((n) => n + 1);
          }}
        />
      )}
      {mailSentRecent && !finished && (
        <div className="stp-sp-mail-sent" role="status">
          Mail sent
        </div>
      )}

      {openSpend && !finished && (
        <SpendDialog
          open={openSpend}
          balance={s.balance}
          onAccept={(amount) => s.decideSpend(openSpend.prompt, true, amount)}
          onDecline={() => s.decideSpend(openSpend.prompt, false)}
        />
      )}

      {session.phase === "aborted" && !session.early && (
        <AbortedOverlay reason={session.abortReason} spent={spentInSession(session.spends)} onRetry={props.onRetry} testResults={testResults} failed={failed} fail={failNote} />
      )}
      {session.phase === "aborted" && session.early && !unscored && (
        <EarlyStopOverlay
          reason={session.abortReason}
          spent={spentInSession(session.spends)}
          onKeepWatching={punishment ? undefined : s.keepWatching}
          onRetry={props.onRetry}
          failed={failed}
          fail={failNote}
        />
      )}

      {session.phase === "complete" && punishment && <PunishmentDone save={s.save} onRetrySave={s.retrySave} />}
      {session.phase === "complete" && !punishment && (
        <CompleteSummary
          start={s.start}
          data={data}
          session={session}
          save={s.save}
          promptCount={s.prompts.length}
          onRetrySave={s.retrySave}
          testResults={testResults}
        >
          {regionsSummary}
        </CompleteSummary>
      )}

      {loopSaveShown && (
        <LoopSaved
          save={s.save}
          previousSec={previousExposure(scene)}
          minMinutes={policy.minMinutes}
          onRetry={s.retryLoopSave}
          onAgain={props.onRetry}
        >
          {regionsSummary}
        </LoopSaved>
      )}

      {!finished && !loopSaveShown && (
        <SlimTimeline
          session={session}
          scene={scene}
          videoTime={s.videoTime}
          furthest={s.furthest}
          durationSec={s.durationSec}
          showAttention={policy.rules.includes("attention")}
        />
      )}
    </>
  );
}
