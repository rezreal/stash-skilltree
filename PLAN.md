# Skilltree — plan

A UI-only stash plugin that turns the library into a skill tree: a graph of
topics and levels you work through by actually watching, following and
performing what the clips ask. Progress is earned through checks (eye
tracking, voice, webcam, a distance sensor following funscripts), not by
pressing play.

Mockup: https://claude.ai/artifact/3w16htoe4NSEi9kctwkWAE (private)

## Principles

- **Everything in the browser.** No backend process. Sensors via WebUSB
  (Tobii 4C through the tobiifree protocol), Web Bluetooth (distance sensor),
  getUserMedia (mic, webcam). ML models (MediaPipe, local speech-to-text) are
  served from the plugin's own `assets`, never a CDN.
- **All configuration lives in stash custom fields** with flat `st.*` keys.
  Custom field values must be scalars (string, number, bool), so lists are
  comma-separated strings.
- **Progress lives on scenes and tags**, so balance, depth and streaks are
  derived from data, never stored twice.
- **A viewing session is a transaction.** Nothing is written until a clip is
  completed. Abort (Esc, auto-abort, a clip that can't pass any more, tab close,
  crash) means it didn't happen. The one exception: with a punishment tag set up,
  an attempt that a rule ended leaves `st.failed_at` on its scene.
- **Coins are strictly virtual.** No way to buy or export them.
- Works behind a reverse proxy with a path prefix: every request is built from
  stash's `<base href>`.

## Data model

### Tags (`st.kind` decides the role)

| Key | Example | Meaning |
|---|---|---|
| `st.kind` | `interest` | `interest`, `trigger`, `policy`, `prompt`, `auto-marker`, `replay`, `reward`, `punishment` |
| `st.topic` | `fixation` | topic id (interest) |
| `st.level` | `2` | depth inside the topic, 0 = entry (interest) |
| `st.need` | `3` | completed scenes needed to complete this level (default 2, capped at the level's scene count) |
| `st.requires` | `relaxation:1,deepening:2\|fixation:2\|$80` | extra requirements, see below |
| `st.trigger` / `st.trigger_role` | `x` / `installed` | trigger pairs: installed → used is a hard edge within a performer |
| `st.policy` | `attention,prompts` | watch policy rules for tagged scenes |
| `st.min_minutes`, `st.track_min`, `st.hold_tol`, `st.hold_min_ms`, `st.idle_max`, `st.reward_mult` | | rule thresholds |
| `st.check` / `st.target` / `st.action` | `gaze` / `eyes` | prompt marker tags (see tools/extract_markers.py) |
| `st.paid`, `st.unlocked_at` | | written by the plugin when a priced node is bought |
| `st.reward_exclude` | `102,7` | reward tag: clips with one of these tag ids are never a reward |
| `st.reward_since`, `st.reward_run`, `st.reward_earned` | | reward tag, written by the plugin: the run and the rewards earned, counted up to `since` |
| `st.reward_drawn`, `st.reward_scene`, `st.reward_drawn_at`, `st.reward_started_at` | | reward tag, written by the plugin: rewards drawn, the clip drawn last, when it was drawn and first played |
| `st.punish_after` | `3` | punishment tag: failed clips in a row that draw a punishment video (1–10, default 3) |
| `st.punish_since`, `st.punish_fails` | | punishment tag, written by the plugin: the fails in a row, counted up to `since` |
| `st.punish_scene`, `st.punish_drawn_at` | | punishment tag, written by the plugin, only while one is open: the clip and when it was drawn |

### Requirement grammar (`st.requires`)

`,` = AND (binds loosest), `|` = OR, no parentheses (every monotone rule can
be written as an AND of OR-groups).

- `topic:level` — that level of that topic is **complete**
- `$n` — pay n coins. As its own group it is a **price**; behind `|` it is a
  **buyout** of the other alternatives

Every level L > 0 implicitly requires `topic:L-1`.

### Scenes (written by the plugin)

`st.completed_at`, `st.completions`, `st.earned`, `st.spent`,
`st.exposure_seconds`, `st.markers_extracted_at`, `st.markers_model`;
`st.quality` (0–1, or `unscored`) and `st.missed_prompts` of the latest
completion, `st.rewarded_at` (last drawn as a reward video),
`st.failed_at` (latest attempt a rule ended), `st.punished_at` (last drawn as a
punishment video).

### Performers (written by the plugin)

`st.gaze_regions`: where the viewer looked on the clip's person, summed over
saved sessions — JSON `{"v":1,"sessions":n,"sec":{"eyes":12.3,...}}`.

### Markers

Prompt markers: primary tag carries `st.kind=prompt` and `st.check`
(`repeat`, `gaze`, `action`, `spend`, `mail`, plus `st.target`/`st.action`). The
marker window (`seconds`..`end_seconds`) is when compliance is checked.
`repeat`: title = phrase; the window stays open 3 s past an explicit end
(the marker covers the clip saying it, the viewer answers after).
`spend`: title = amount.
`mail`: title = the draft's body, optionally led by `To: … |` and
`Subject: … |` (a literal `\n` is a line break). The draft opens over the clip
at the start and plays along; the end is the latest time to send it, so from
there the clip waits until Send. Sending passes the prompt; nothing is sent.

## Semantics

- **Node** = one (topic, level), formed by the interest tag(s) carrying it.
  A scene belongs to every node whose interest tag it has; with several levels
  of one topic, only the deepest counts.
- **Node state**: `locked` (requirements unmet) → `open` → `complete`
  (completed scenes ≥ need).
- **Levels are global**: they measure the user, not a performer. Performer
  chronology and trigger installed → used are both hard.
- **Performer chronology** (hard, `src/play/chronology.ts`): a performer's
  clips are watched in date order across *all* their clips the plugin knows
  (tree scenes and series parts, not per topic). A clip may be offered only
  if, for each of its performers, every other clip of that performer with a
  strictly earlier date is completed — so a clip with several performers
  waits until it is next in line for every one of them. Same-date clips don't
  order each other. Undated clips are outside the chronology: they neither
  block nor are blocked (lint reports them). Completed clips stay allowed
  (repeats to earn were watched in their turn). It applies wherever a clip
  can be offered, ANDed with triggers and the daily-series rule: continue /
  explore / earn, performer switches and the start screen (a performer is
  listed only with a clip in line in an open node), and series cards (a
  series part waits like any clip; since parts count, a daily part that is
  next in line holds the performer's later clips until it is watched). When
  the performer's best continue clip is held back, the suggestion result
  says which performer it waits for, their next clips in line, and whether
  all of those are in locked levels (stalled until other levels open).
- **Fog of war**: visible = complete ∪ open ∪ *ahead*. Ahead = locked nodes
  that would open if every currently open node completed. OR alternatives
  stay hidden until their own nodes are visible. *Gate* = a node whose only
  unmet groups can be paid now.
- **Fog view** (the player's tree; the author view shows everything): hidden
  nodes are not drawn and nothing points towards them; ahead nodes are
  anonymous "?" discs whose unlock condition is phrased with visible nodes
  ("Opens after 3 more scenes in Relaxation L1"); gates show their price, and
  their topic only once the player has an open or complete node in it. Only
  such entered topics are ever named or labelled; header counts and the
  depth sidebar never reveal totals or levels beyond the reached one + 1.
  The view frames the drawn nodes only.
- **Layout**: organic, force-directed over the full graph (so fog clearing
  never moves nodes): a virtual START node fixed at the origin with entry
  nodes hanging off it, springs along requirement edges (previous level
  short and strong, explicit cross-topic edges long and weak, OR
  alternatives share one spring), repulsion between nodes, a weak pull
  towards each topic's centroid and a gentle radial bias by `depth(n) = 1 +
  max over groups (min over alternatives of depth(alt))`, so the tree grows
  away from START without levels sitting on rings. Initial positions come
  from a PRNG seeded by the node keys; fixed iteration count with cooling.
- **Lint** (author view): unreachable nodes (reachability fixpoint, costs
  treated as payable) = error; cycles only through one alternative = warning;
  unknown topic/level refs; level gaps; nodes without scenes; need > scene
  count; trigger used but never installed; malformed `st.*` values;
  chronology stall = warning (a performer's unwatched dated clip counts only
  for unreachable nodes, so their later clips can never come up).

## Watching

Watch policy = rules composed per scene from its tags:

- `attention` — gaze inside the video (with margin) for ≥ 90% of duration,
  attended intervals tracked (seeking is harmless). Grace → pause → abort.
  **"Close your eyes" as a webcam action** lifts the gaze requirement while
  its window runs (`eyesClosedLift`): lost eyes, looking elsewhere and a
  spiral's centre don't matter, with any gaze source, and no nudges are sent.
  A gaze or `eyes_open` prompt that starts later ends that. Presence still
  ANDs in; the webcam scores the action.
  **Spirals narrow the field** (`src/integrations/spiralviz.ts`): while the
  Spiral Visualizer plugin draws a spiral over the scene (audio-only clips;
  `window.stashSpiralViz.status()` read on every tick: active, this scene,
  renderer `spiral` or its `rings` fallback, not its VR player), the gaze has
  to stay at the spiral's centre instead of anywhere on the player. Same
  classifier, grace and pause, so blinks, short glances and lost eyes are
  treated as before. The region is the `screen_center` target plus the 80 px
  margin the check allows around the video (320 × 215 px radii on a 1080p
  screen), at the centre of the visuals' stage. The whole player counts again
  during gaze prompts (own target), phrases to say (read off the banner),
  actions that close the eyes or move the head, spend prompts and mail
  drafts, and in track clips (the guide). Tobii and mouse only: head gaze in
  a headset is too coarse and the spiral isn't drawn there; without a gaze
  source the focus/activity stand-in is unchanged. MilkDrop visuals have no
  centre to look at. A spiral that is part of a video file isn't recognised.
- `exposure` — loops: audible playback time, adds up across sessions, may run
  in a background tab. Stopping a loop saves its minutes.
- `prompts` — markers: repeat-after-me (local STT, fuzzy match), webcam
  actions and body poses (MediaPipe: nod, shake, eyes closed/open, hand
  raised, still, arms up, hands on head, hands together, hugging oneself (each hand on the
  opposite shoulder or upper arm; one hand hidden: can't tell), kneel, kneel
  sitting on the heels, stand, lie down; yoga: cat, cow, extended puppy,
  downward dog, plank, plow, straddle stretch, upward seated straddle, child's
  pose, standing forward fold, happy baby, savasana, upward salute, warrior II, tree, cobra, butterfly, shoulder stand;
  mouth open / closed from the face's jawOpen, a hand at the mouth or (sniff)
  at the nose from the pose - the nose zone reaches down past the mouth, since
  the two are too close to tell apart, but not to the chin; the mouth zone reaches
  about 8 cm further down, since the pose's finger points are the knuckles - and only the
  gesture is judged; a slap (a hand from away to a cheek within 0.3 s and back
  within 0.7 s, each hand followed on its own so one passing by doesn't count; ×N in the title counts), a kiss (pursed lips close or coming closer; a face lost during it
  still counts) and a hand at the throat, placed from nose, mouth and shoulders in
  shoulder widths (`gestureZones.ts`), limits estimated and not tried on a camera; stroking / hands off: at least one hand (wrist, index knuckle, or index and
  middle finger from the hand model) moving back and forth
  near the crotch, along the body axis (shoulders to hips) or, seen from the
  side, outward from it (from the front, across the axis is only sideways, like
  typing, and doesn't count), placed from the hips in shares of the torso's length, with a per-browser stroke-camera calibration
  at /skilltree/stroke-camera (framing, 3 s to get in place, 5 s stroke, 3 s rest; the stroke's size is
  the median over 1 s windows, so the hand's way to the lap doesn't count); windows over
  10 s score poses, mouth closed, still, stroking and hands off by the share
  of time in them; in a VR headset, while a WebXR session tracks hands,
  the action prompts are judged from hand tracking and the head pose
  instead (README "Hand tracking"), with a separate calibration recorded in
  VR, and actions XR can't judge are not checkable), gaze targets on the
  person in the video (MediaPipe
  pose/face/hand on the video frames mapped to screen coordinates), spend
  prompts (hold-to-confirm or voice; declining fails the clip). A missed
  prompt up to 10 s long is replayed once (the clip seeks back to it);
  longer windows only count toward the prompts share at the end. A marker
  tag with `st.kind=replay`, `st.replay=yes|no` overrides this per marker.
  **Gaze prompts replace the attention target** while their window is
  active: attending = gaze inside the target region (`off_screen`: gaze off
  the video, or lost for longer than a blink; `eyes_closed`: eyes
  closed — tracker present without gaze or webcam blink scores; an explicit
  "open" wins), so the usual grace → pause → resume → abort applies to the
  prompt ("Your eyes are open – close them to continue"; resumes as soon as
  the eyes close). The callout at the gaze point points at the target
  region; for off_screen it has no arrow, says "Look away from the screen"
  and shows only while the gaze is on the video, and the centred pause
  overlay then drops its text and countdown. No evidence (target not located, nothing tracked) counts
  as attending; presence still ANDs in. Overlapping gaze prompts: the one
  that started last leads; earlier ones count the overlap as no evidence.
  Scoring: windows ≤ 10 s (`LONG_WINDOW_SEC`) need a continuous hold of
  `holdSec`; longer (sustained) windows pass when ≥ 75 %
  (`SUSTAINED_MIN_SHARE`) of the evidence time was on target (and at least
  `holdSec` of it); time without evidence neither counts nor is required.
  The banner shows that share ("eyes closed 82% · need 75%").
  While an eyes_closed prompt runs the video dims a little (setting
  `eyesClosedDim`, default 30 %, capped at 60 % so the screen still lights
  the face for the webcam; 0.9 s fade in and out): the cue to close them and
  what a peek sees. The bar and the prompt banner stay bright.
  While a gaze prompt with a region on the video runs (every target but
  eyes_closed and off_screen), everything around the region blurs (setting
  `focusBlur`, default 60 % = sigma 12 px at full reach, 0 = off). A WebGL2
  canvas over the video redraws each frame through a fragment shader: the
  blur grows from 0 at the region's edge (its ellipse; a polygon by the
  ellipse through its bounding box's corners) to full 3.2 units out, the
  unit being the region's size capped at 100 px so large regions keep blur
  on screen; 16 Gaussian taps per pixel from the mip level matching their
  spacing. The blur builds up (smoothstep) over the first 8 s of the window
  and eases out at the end or when the region is lost for 1.5 s. It
  breathes every 6 s: up to 35 % softer while reaching 40 % further out,
  then strong and close again (none with prefers-reduced-motion). The canvas
  takes over the video's CSS filter (stash's Filters panel); a video stash
  rotates or scales is not blurred (src/player/focusBlur.ts,
  focusShader.ts, FocusBlur.tsx). A backdrop-filter version showed no blur
  over stash's player.
- `track` — funscript + BLE distance sensor. Depth = 100 − pos (funscript
  pos 100 = top of the stroke = out, 0 = deepest; files marked `inverted`
  are taken as is); the guide shows IN at the top. Sections: stroke (range +
  turning-point timing), hold (time inside band; flat with depth), ramp
  (sample-wise with lag compensation), idle (flat near 0, not scored, used
  for drift correction). Lag measured per session. User limits (max depth,
  max hold) stop scoring beyond them. Attention relaxes during track sections.
  Only scenes with a policy tag naming `track` get it (user decision: a
  funscript alone is not enough); without a connected, calibrated sensor it
  stays unscored. The sensor menu at /skilltree/sensor has four sections: Status
  (connection, auto-connect switch, live raw/position with a 10 s trace,
  readiness checklist), Calibrate (rest → deepest → check & save wizard),
  Range & limits (no-target raw range, max depth/hold, saved into the plugin
  settings) and Device ("Find my sensor"). Auto-connect (per browser, on by
  default): dropped links retry every ≤ 5 s, polled reads that fail or hang
  (2 s) three times in a row drop and re-open the link, a known sensor
  comes back when a track clip starts, and after a reload where the browser
  lists earlier grants (`getDevices`); otherwise the Watch/Test click of a
  track clip connects it (the click is the gesture the picker needs).
  Disconnect stops it until Connect. Match glow (`trackGlow`, default 70 %):
  the video's edges light strong green while the position is on the
  (lag-compensated) target, yellow turning red the further off (stroke
  15→45, hold 8→25, ramp 8→30 units), smoothed over 250 ms; only in scored
  sections with a live, calibrated sensor.
  Toy Sync (separate plugin, repo stash-toy-sync: Lovense vibrators and
  DG-LAB Coyote e-stim over Web Bluetooth, driven by the funscript):
  gating (`toyGate`, default on) sends `window` event `toysync:gain`
  {source: "skilltree", gain} = 1 − mismatch in 0.05 steps (1 when nothing
  is judged), null when the clip ends. Nudges (`nudgeTrack`, `nudgeGaze`,
  default on) send `toysync:nudge` {source, reason: "track" | "gaze"} after
  the condition held 1 s, then every 5 s while it lasts: track = mismatch ≥
  0.6 while playing; gaze = a gaze prompt reports "off" or the eye tracker
  sees the viewer look away (never on the fallback, never in a background
  window); none during a spend prompt or an open mail draft. Toy Sync
  rate-limits nudges (cooldown, per-minute cap) and only e-stim devices at
  their calibrated nudge level act on them.

- **How it is going, and stopping early** (`src/play/outlook.ts`) — every tick
  works out how much room each rule has left. The score chip in the top bar
  shows the rule closest to failing, in three states that differ in shape and
  words as well as color: on track (a dot and the score, quiet), getting close
  (triangle), about to fail (octagon, filled). Visual only.
  - Attention: the seconds that may still be missed. Close from half of the
    allowance (at most 60 s), about to fail from 10 s (on short clips a fifth
    of the allowance, at least the grace period). One look away costs about
    2 s before the clip pauses, so 10 s is a handful of them.
  - Prompts: how many more may be missed, counting prompts checkable now.
    Close at one, about to fail at none, and only once one was missed. Where
    every prompt is needed and none was missed, only a prompt on its last try
    warns. Mail drafts can't be missed.
  - Track: close from 5 points above `trackMin`, about to fail below it in the
    clip's last quarter. It can recover, so the verdict stays at the end.
  - Exposure adds up over visits and never warns.
  - A worse state shows at once (track after 3 s), a better one after 3 s.
  - Once passing is impossible the clip is aborted right there, with why and
    Keep watching / Try again / Back to choices. Certain means: attending
    everything from here on, or from the earliest point a prompt replay can
    still seek back to, isn't enough; or passing every undecided prompt isn't,
    those not checkable right now included. An unknown duration never fails
    early. It has to last 1 s and waits while a checkable prompt is answered
    or replayed, or a spend prompt or mail draft is open.
  - It is an ordinary abort: coins sent and mails written in the attempt are
    dropped with it, nothing is stored. **Keep watching** leaves the session
    aborted (`unscored`), so no later event can count: no checks, pauses,
    locks (speed included), nudges, camera or microphone, no second question,
    no summary. "Not counted" stays in the corner.
  - Loops (exposure without attention or track) never stop early, whatever
    their prompts say, because stopping one saves its minutes. Exposure with
    track saves minutes only when the clip passes, so it may stop.
  - Test mode only says "a real clip would stop here": it can seek back and win
    time again, and is there to try every check.
  - Headset HUD: the rule at risk in the bar, Keep watching and Try again as
    buttons. Back to choices isn't there: the choice screen is on the page,
    which can't be seen in an immersive session.

- **Gaze regions** — with a real eye tracker (not the mouse stand-in) and
  video analysis on, MediaPipe pose + face run on the clip at ~2 Hz (the
  prompt checks' frames are reused around gaze prompts) and every gaze
  sample's time goes to the body region it lands on: eyes, mouth, hands,
  face, chest, groin, hips, torso, legs, feet (the most specific region
  wins), else rest of the body, elsewhere in the video, off the video.
  Counted only while the clip plays in front. The summary shows the
  session's shares; once the session is saved (complete, or a loop's
  minutes; ≥ 5 s counted) they are added to every performer of the clip
  (`st.gaze_regions`); the start screen's performer cards show the top
  three ("You looked at eyes 30%, face 22%, chest 12%", every region in
  the tooltip). Setting `gazeRegions` (default on).

- **Fullscreen** — a clip started with Watch (not an exposure loop) goes
  fullscreen when stash's player appears, using the click's user activation
  (kept across the in-app navigation, ~5 s in Chrome). Without it (reload,
  slow load, the sensor picker used it) the clip starts in the page. Setting
  `autoFullscreen` (default on).

- **Presence** — during a session the webcam runs continuously and the
  viewer must be in front of it (face or body found). Attention = present
  AND (gaze on the video, or the focus/activity stand-in without a
  tracker; during a gaze prompt: following the prompt). A setting makes the webcam required (default) — without camera
  permission a session cannot start. The camera is released when the
  session ends.

## Economy

- Earn per counted clip: `duration-based base × quality × st.reward_mult ×
  repeat decay (×0.5 per repeat) × streak bonus`, optional daily cap.
- Spend: `$n` requirements (price/buyout), spend prompts inside clips, toll
  levels (levels whose clips all ask to spend; paid once, passable for good).
- Clips you can't afford are never suggested. When blocked, an *Earn*
  suggestion (high-effort interactive clip) takes the slot.
- Streaks reward (more lookahead, bonus multiplier); optional reversible
  "rust" per topic, off by default. No progress loss.

## Reward videos

Clips the viewer earns by doing especially well and may then watch freely for
a day. Logic in `src/play/rewards.ts`, writes in `src/play/rewardStore.ts`.
Without a tag with `st.kind=reward` nothing about it shows. Coins play no part.

**Earning.** Three very good completed clips in a row earn one reward: quality
of at least 90 % and no missed prompt (one passed on replay isn't missed). A
weaker completed clip resets the run. Aborted and early-stopped clips aren't
completed, so they neither count nor reset, and test mode has no writer.
Exposure loops, and clips where no rule could be judged, are stored as
`unscored` and do neither as well. A repeat counts like any completed clip.

**State.** A completion writes `st.quality` and `st.missed_prompts` in the same
`sceneUpdate` as the completion itself. The reward tag holds a checkpoint: run
and earned count up to `st.reward_since`. What is true now is always
`foldRewards(checkpoint, scenes)`: the completions after the checkpoint,
replayed in order. With several reward tags all are the pool; the one that has
started counting holds the state, else the lowest id.

- Only clips completed after counting began count: `since` is set with the
  first look at the choice screen, or the first clip, after the tag is set up.
- A tag write that fails is made up for on the next choice screen or clip. The
  one gap: if the same clip is completed again before that, its earlier
  completion is overwritten and doesn't count. It never counts twice.
- Folding is idempotent, so two tabs settling the same clips give the same
  result. The tag is read fresh inside a Web Lock, so tabs of one browser take
  turns (only in a secure context; else like two devices).
- Earning and drawing write different keys; what is left is earned − drawn. Two
  devices drawing at the same moment both write the same `st.reward_drawn`: one
  reward is used, the last clip written wins, and the tag is read again before
  a clip plays.
- Drawing is one write on the tag (reward used, clip named), so a reload can't
  draw again. `st.rewarded_at` on the scene follows; until it is there,
  `st.reward_drawn_at` stands in and the next draw writes it.
- Dates are the browser's: a device whose clock is behind `since` can lose
  completions.

**Drawing.** The pool is every scene with a reward tag, without excluded
tags and exposure loops. A clip must meet the suggestions' own requirements
(`openClips` in `suggest.ts`: open level, triggers, daily series). That is
never relaxed: with an empty pool the reward is kept and the card says why.
Performer chronology doesn't apply: it orders what to watch next, a reward
counts for nothing, and a performer with hundreds of clips would have only the
one next in line. Reward scenes outside the tree are loaded separately (`loadTaggedScenes`) and kept out
of the library, so the tree, chronology and suggestions don't see them. They
have no level and are always open, except when a copy in the
tree isn't open or when one of their tags has broken `st.*` fields.

- Same title and performers (or none on either) count as one clip; scenes
  without a title never do. An excluded tag on one copy excludes all.
- Never drawn goes first, then the longest wait (the oldest quarter, at least
  three, so it stays a draw). A clip played within 30 days (`st.completed_at`
  or stash's `last_played_at`) waits as if drawn that day.
- Within those, chance is weighted by performer: 8 in a daily series the viewer
  is in, 4 favorite in stash, 2 played before, 1 otherwise or without
  a performer.
- One reward at a time: the next is drawn once the current one's day is over. If a
  drawn clip can't be found any more before it was played, the draw is repeated
  for free.

**Watching** (`src/session/RewardSession.tsx`, `?skilltree=reward`). There is no
session behind it: no camera, microphone, checks, prompts, locks, nudges or
writer. The only write is `st.reward_started_at`, and the first play is held
until it is stored. The clip then stays open until the next day boundary
(`dayStartHour`); a drawn clip that wasn't played doesn't expire. A viewing that
runs across the boundary may go on to its end (seeking included), then the clip
is locked. Stash's own play count and resume time work as for any play. The
headset HUD shows the same label (`rewardHudModel`).

## Punishment videos

The counterpart: failing too often in a row draws a clip that has to be passed
before Skilltree starts anything else. Logic in `src/play/punishments.ts`, writes
in `src/play/punishStore.ts`, the block in `src/session/PunishGate.tsx`. Without a
tag with `st.kind=punishment` nothing about it shows, is asked or written.

**What is a fail.** An attempt that a rule ended: stopped early because it
couldn't pass any more, away too long, below a threshold at the end, a declined
spend prompt. Never a fail: stopping it, closing the tab, loops, test mode, an
attempt in which the required camera went away. Stopping just before failing
therefore avoids the count; that is accepted, since stopping must stay free.
A passed clip of any quality sets the count to zero; loops and clips where nothing
could be judged do neither.

**State.** As with rewards: a fail writes `st.failed_at` on its scene, the tag
holds a checkpoint, and `foldFails` replays what came after it, so a failed tag
write is made up for and two tabs can't count twice. (Failing the same clip twice
before a failed write is made up for counts once.) The write that uses up the
fails also names the clip, so a reload can't draw again.

**Drawing.** Every clip with the tag, whether its level is open or it is in the
tree at all: the tag alone is enough. Left out: loops, clips with
spend prompts (they could be unaffordable) and clips without a video. Never drawn
goes first, then the longest wait. With nothing to draw there is no punishment and
the count starts again. A clip deleted from stash is drawn again; one that
doesn't play offers "Draw another clip", which lifts the punishment when there is
no other. So there is always something to play.

**Passing it.** `/scenes/42?skilltree=punishment` runs a full session under the
clip's own rules, which never get easier, however often it fails,
since failing on purpose would be the way around it. A prompt that is never recognised
therefore holds the punishment until the prompt or the tag is changed in stash.
A failed try writes nothing and adds no further punishment.
Passing it is the only write: no completion, coins, reward run, series part or gaze
regions. It doesn't expire.

**What is blocked.** Everything Skilltree starts: suggestions, daily series,
reward videos, test mode. The tag is read again before every attempt, so other tabs
and devices follow; what already runs is not interrupted. A daily series can lose
its run meanwhile, and the card says until when. A started reward's day goes on.
Not blocked: the tree, Setup, calibration, the webcam test and playing a clip in
plain stash.

**No way around it**: no switch turns it off while one is open,
and Setup doesn't change its tag until it is passed. Editing the tag in stash
itself can't be prevented. Stopping the video always works, at once. Resetting all
progress as the way out was discussed and is left for later.

## Daily series

Stash groups keep their scenes in order (`scene_index`) and carry custom
fields, so a series is configured on its group:

- `st.series = daily`: parts are watched in order, at most one per day.
- `st.reset = start` (default) or `step_back`: what happens when a day is
  missed after the series was started.
- The position is derived, never stored: the current run is the longest
  prefix of parts 1, 2, 3 ... completed on consecutive days, ending today or
  yesterday. Rewatching part 1 after a miss overwrites its date, which breaks
  the old chain, so the run restarts naturally.
- A plugin setting sets when the day ends (e.g. 04:00) so late sessions
  count for the right day. `dayStartHour` (default 4) also applies to the
  streak and the daily earn cap.
- Part order: `scene_index` ascending; parts without an index come after
  those with one; ties by scene date (undated last), then scene id.
- States: *not-started* (part 1 never done: any day, no deadline), *due*
  (run ended yesterday: next part today, deadline = next day boundary),
  *done-today* (next part unlocks tomorrow), *broken* (last run day before
  yesterday), *finished* (all parts in one run; stays finished).
- `step_back`: every missed day (from the day after the last watch up to
  yesterday) steps the position back one part, never below 0; the next part
  is the one after it. Parts are then watched again, which overwrites their
  dates, so the position is derived from the most recent completion: part e
  on day D means position e at the end of D if some history of daily watches
  and misses explains the stored dates (walk backwards: part P's date = that
  day → watched; otherwise a miss from P+1, or, if P's date is later, an
  earlier watch overwritten by a rewatch). Today's position is
  `max(0, e − missed days)`. A completion no history explains (a part
  watched out of order) is skipped and its day counts as missed.
- The choice screen shows an active series as its own card (part, run
  length, time left today); later parts are not suggested early: series
  parts never appear as normal suggestions except the next part of a series
  that is not done for today.
- Falling back only moves the series position. Levels and coins earned stay.
- Malformed `st.series` / `st.reset` values and series without scenes are
  lint errors. The Setup view has a Series tab writing only these two keys.

## Flow

Start: pick a performer → each step suggests 1–2 scenes (continue / explore /
earn) from open nodes, plus a switch-performer row ranked by topic overlap →
player with live checks → completion summary (coins, nodes out of the fog).

**Short on time** (`suggestShort`, `src/play/suggest.ts`): a control in the
heading row, off by default, limits the clips offered to 10, 20 or 30 minutes.

- The hard filters stay as they are (reachable node, triggers, daily series,
  chronology, affordable); the limit only picks among what they leave, so it
  never skips ahead in a performer's date order. With it off, `suggest()`
  runs unchanged.
- The current performer's new clips that fit come first. If none fits, other
  performers' do, one each, in the order of the switch row; the card says
  that it switches performer, and watching it makes them the current one. The
  switch row then lists only performers with a clip that fits. On the start
  screen the picks sit above the performers.
- New clips left over in complete levels count too: they are next in line and
  hold the performer's later clips.
- Nothing new fits: the page says so and shows the shortest available clip
  with its length, plus one repeat that fits. Repeats never come up while a
  new clip fits.
- The time is `playSeconds` (`src/play/economy.ts`): the file's duration, or
  for loops the listening still missing from `st.min_minutes`. Replayed
  prompts, spend and mail holds and attention pauses depend on the viewer and
  are not counted. An unknown length never fits and reads "length unknown".
- Daily series cards stay whatever the limit, since a missed day can break
  the run; a part over the limit says how long it takes.
- The limit lives in the URL only (`short=20`): reload and back keep it, but it
  isn't remembered. The "next clip" links after a clip open the choice screen
  without it. Nothing plays on by itself, and in a headset the clip is picked
  on this same screen, so the limit needs nothing in `src/xr/`.

## Deep links

The URL is each page's state: every click that changes the view pushes a
history entry and the page renders from the query string, so back, forward
and reload restore exactly what was open (typing in a search box replaces
the entry instead of adding one per keystroke):

- `/skilltree?node=Relaxation%3A2&performer=12` — tree, node selected, performer filter
- `/skilltree?fog=1&performer=12` — the viewer's fog view
- `/skilltree?view=setup&tag=345` — setup, tag 345 in the editor
- `/skilltree?view=setup&tab=ladder&topic=Relaxation` — topic ladder
- `/skilltree?view=setup&tab=series` — daily series setup
- `/skilltree/sensor?tab=status|calibrate|range|device` — sensor menu
- `/skilltree/play?performer=12` — play: that performer's suggestions
- `/skilltree/play?performer=12&short=20` — the same, only clips within 20 minutes
- `/skilltree/play?test=1&funscript=1&prompts=1&tags=4,9&q=intro&page=2` — test mode with its search
- `/scenes/42?skilltree=reward` — the drawn reward video; any other clip is locked there
- `/scenes/42?skilltree=punishment` — the open punishment video; any other clip is refused there

On the play page a link wins over the remembered performer / test mode and
becomes the remembered choice; a bare /skilltree/play (the nav entry)
resumes the remembered one.

A tag implies the tags tab, a topic the ladder tab; fog=1 wins over setup
(setup needs the author view); unknown nodes or performers are dropped.

## Test mode

A per-viewer switch in the choice screen header (localStorage) replaces the
suggestions with a test panel: search ANY stash scene (tags, all must match;
has funscript = `interactive`; has prompt markers = `markers_filter.tags` on
the `st.kind=prompt` tags; title contains), 25 per page, newest first.
"Test" opens the scene page with `?skilltree=test` (`test-loop` for exposure
loops: permitLoop is decided from the URL before the policy is loaded). A
scene outside the library is loaded on demand with the library's fields and
mapping, so its policy comes from its tags as usual. The session runs every
check (camera gate, presence, prompts, track, flashes, pause/speed locks,
hidden next/previous video buttons; seeking stays possible) but gets
`persist: false`: it has no SessionWriter (`src/session/writes.ts`), so nothing is committed or stored and nothing is paid; the summary previews
the would-be commit and the rule results ("Test mode – not saved"), the top
bar shows TEST. Stash's own player still records its play count / resume
time as for any play.

## Webcam test

`/skilltree/webcam-test` (`WebcamTestScreen.tsx`, linked from the play header's
Camera menu, the test panel, the tree's Setup and the sensors panel) shows live what the webcam checks detect, outside a
clip: the mirrored picture with the body and hand points, whether a face, body
(a shoulder), hands, legs (hip to knee) and feet (ankles) are found, the analysis rate, and every webcam action with its
result, measured value and limit.

- It runs the session's own checkers (`src/checks/webcamTest.ts`): the spec
  `promptSpecs` gives a marker with the default window, the thresholds, the
  stroke-camera calibration, the shared camera at the action rate. There is no
  second implementation to drift. `ActionCheck.live()` reports the latest frame
  (verdict, readings with their limits, what is missing) and never affects
  `result()`.
- The list is `PROMPT_ACTIONS` without Toy Sync's; a new action doesn't compile
  until it has a group. Body poses have no single number, so they show the
  posture hint instead.
- When a checker passes, that is one detection, and a fresh one takes over: at
  once for movements (nod, head shake, blink), after 0.5 s of letting go for
  held actions, so one long hold counts once.
- The hand model runs only while a group with a check that needs it (fist, sniff, slap, hand on throat, stroking) is
  shown, as in a session. If the analysis falls below 70 % of the action rate,
  the page says so and suggests another group.
- Pose and hand points are steadied before anything is measured on them, in
  clips too (`src/perception/steady.ts`): a one-euro filter, strong at rest and
  open during movement, and a resting point that jumps is held for one frame.
  A median would erase fast strokes at low analysis rates. The page also shows
  a changed result only once it lasted 0.4 s, and mean values.
- A picture darker than 0.2 of full brightness for 3 s (`light.ts`) counts as
  too dark: the camera may then drop to 15 pictures per second, so that its
  automatic exposure can be longer, and the page says so. "Wide picture" asks
  for 16:9 (per browser, clips too); browsers have no control for a fisheye.
- Two webcams can run together, chosen on this page (`skilltree.cameras`, per
  browser) and used by clips too (`src/checks/twoCameras.ts`). Each is analysed
  by itself; the second one's frames carry `camera: 1`. An action check runs
  once per camera and answers from the clearer one (`src/prompts/cameraPick.ts`:
  visibility of the parts the action needs, a face turned to the camera, with a
  margin and a dwell time), because positions from two pictures can't be mixed.
  Actions towards or away from the camera, and the stroke calibration, stay with
  the first. If one camera fails, the other goes on.
- Both cameras' `worldLandmarks` are combined into one 3D body
  (`src/perception/combine.ts`, `ViewerFrame.body`; switch on this page, on by
  default). The turn between the cameras is found from the two bodies, gathered
  over 15 s, and learnt anew when they stop agreeing. Each camera counts a tenth
  along its own line of sight; bodies are interpolated to the same moment; down
  is square to both cameras' horizontal axes, so tilted cameras are fine. Below
  about 40° between the cameras, or while they disagree, it isn't used.
- Picture points are measured and 3D partly guessed, so 3D only adds
  (`src/prompts/body3d.ts`): strokes out from the body's front (bigger swings and
  one more of them than in a picture), poses a camera sees from the wrong side
  (the 3D body is looked at from the right one, same rules), and a hand that is
  in line with the face, the other hand or the crotch but not near it. The stroke
  calibration stays the first camera's.
- `hands_off` needs both hands seen and away from the crotch and the breasts
  (`HANDS_OFF`, in torso lengths), not just no stroking.
- The webcam's models run in a worker, one per camera (`src/perception/viewerEngine.ts`),
  so video and page stay smooth and two cameras are analysed side by side. The
  worker is a blob made of the functions' own source, which stash's CSP allows
  (`worker-src blob:`); without one the same code runs on the page. The page only
  grabs the picture and does the maths. One picture at a time, so a slow computer
  drops pictures. The first picture may take long while the graphics card
  prepares the models. Measured with two (fake) cameras on a Mac: page blocked 2 %
  of the time instead of 68 %.
- The person in the VIDEO is found in a worker too, with the same engine. It is
  warmed up before the vision status turns ready, and the runner's tick goes on
  while a picture is analysed (the frame keeps its picture's video time, so an old
  one after a seek is ignored). Measured on a Mac at 1080p: page blocked 3 % of
  the time instead of 85 %, but about 7 pictures per second instead of 10; a smaller
  picture didn't make it faster.
- Gaze samples come more often than the video time is read: those with the same
  time wait until it moves (`createPlayGate`), only a clip standing still for
  250 ms is paused.
- The webcam runs only what is needed. Between prompts it looks for a face once a
  second, and for a body when there is none. During a prompt the model its check
  goes by runs at 15 Hz (`modelsFor` in `cameraPick.ts`; both for hand_raised,
  still, drink and the like), and the other one looks at most once a second, when
  the first finds nobody. The test and calibration pages run both.
- Stroke speed (`ratePerMin`) is measured over the last four strokes; the test page
  shows its median over 1.5 s to the nearest 5.
- The camera starts on a click and stops with Stop or on leaving. Nothing is
  recorded, stored, sent or paid.

## Repo layout

```
plugin/skilltree.yml      plugin manifest (ui.javascript, assets, csp, settings)
plugin/skilltree.js       built bundle (generated, not committed)
src/core/                 pure TypeScript: graph, requirements, progress, fog, layout, lint
src/stash/                GraphQL client + loading/mapping stash data into core input
src/ui/                   React (from PluginApi), routes, views
src/index.tsx             plugin entry
tools/extract_markers.py  local-LLM marker extraction from captions
test/                     node --test (TypeScript via Node's type stripping), python tests
build.mjs, build.sh       esbuild bundle; dist/ = zip + index.yml (plugin source)
```

Conventions: TypeScript with erasable syntax only (no enums, namespaces,
parameter properties) so Node can run tests directly; imports use explicit
`.ts` extensions; React, ReactDOM, react-router and react-bootstrap come from
`window.PluginApi` and are never bundled. Commits are authored as
`Anonymous <anonymous@example.com>` with prose messages explaining why.

## Phases

1. **Graph core + author view** — requirement parser, graph builder,
   progress/fog/layout, lint; stash data loading; plugin route with the author
   view (skill tree with author/fog toggle, lint list, per-level tables).
   Marker extraction tool. ← current
2. **Player + attention** — player route with own `<video>`, session
   transaction, attended intervals, fallback attention (focus/mouse),
   completion write-back, choice screen with suggestions, coins.
3. **Eye tracker** — Tobii 4C / ET5 / IS5 over WebUSB through the vendored
   tobiifree SDK (vendor/tobiifree), device calibration plus an affine
   correction, attention from gaze; a mouse stand-in for development.
   The tracker's gaze is relative to the display it is set up for, and it
   can't say which that is. `src/gaze/display.ts` takes the display the window
   is on (its origin on the virtual desktop is negative left of or above the
   main one) until a calibration is saved; the calibration then keeps its
   display, so a window moved to another display reads as looked away from.
   Corrections saved without a display keep the old origin 0,0. The tracker's
   own display area (its corners in mm, `src/gaze/displayArea.ts`) is read on
   connect. A tracker that lost power reports a few mm; that counts as not set
   up (`displayUnset`), and the calibration doesn't start. The area is written
   on a click on the calibration screen, then read back and compared, and kept
   per display in localStorage. Two lines dragged over the tracker's marks
   (`MarkAlign.tsx`) give the size and position: the marks are 184 mm
   apart (`MARKS_MM`). On connect only a reset tracker gets it back,
   before the stored calibration; a plausible area is never overwritten. "Display details" shows the raw corners.
   The dots are placed once the calibration element fills the display
   (`src/player/settle.ts`: requestFullscreen resolves before the resize), and
   a stage that changes during a measurement cancels it. The tracker's own
   calibration is a transaction: start remembers the previous blob, commit (on
   Save) stores the new one, rollback (failure, cancel, leaving) applies the
   previous one again. The blob is stored with its area and applied only on the
   same one; blobs from 0.11.0 and older have none and aren't applied.
   The source (off, Tobii, VR headset, mouse) is picked from a list on
   /skilltree/calibrate and in the sensors panel, saved as the gazeSource
   setting through stash's configurePlugin (like the sensor menu, re-reading
   the settings first: it replaces the whole map).
   WebXR (video in a headset, head gaze, eye gaze where exposed) is
   deferred.
   Then move playback onto stash's own ScenePlayer (patched, overlays inside
   the player container) so transcoding, Handy sync and markers keep working.
4. **Prompts** — markers, local STT, MediaPipe (webcam actions, gaze targets
   on the video person), spend prompts.
5. **Track** — Web Bluetooth distance sensor, calibration, section scoring,
   on-video guide.
6. **Economy + polish** — prices, tolls, streaks, fog reveal animations,
   plugin source publishing.
