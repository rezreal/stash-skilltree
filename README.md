# Skilltree

> **Alpha, in development.** See [PLAN.md](PLAN.md) for the design and phases.

A **UI-only** [stash](https://github.com/stashapp/stash) plugin that turns the
library into a skill tree: topics and levels you unlock by actually watching,
following and performing what the clips ask. Configuration lives in tag
custom fields (`st.*`), progress on scenes.

## Install

**From the Plugin Manager**: Settings › Plugins › Available Plugins › Add
Source, with the source URL

    https://rezreal.github.io/stash-skilltree/index.yml

then install Skilltree from that source. The package includes the MediaPipe
and Vosk models the camera and voice prompts load (Apache-2.0), so nothing is
fetched from a CDN at runtime.

## Development

```bash
npm install
npm run check      # typecheck, tests, bundle
./build.sh         # dist/: plugin zip + index.yml (a stash plugin source)
```

Manual install: run `tools/fetch_models.sh`, then copy `plugin/skilltree.yml`,
`plugin/skilltree.js`, the three `plugin/skilltree*.css` files and
`plugin/assets/` into a `skilltree` folder in your stash `plugins` directory,
then Settings > Plugins > Reload Plugins. Every push to `main` tests, builds
and publishes the package source to GitHub Pages
(`.github/workflows/release.yml`).

## Short on time

The choice screen suggests what to watch next. If you have little time, set
**Short on time** at the top to 10, 20 or 30 minutes. It then offers only clips
that fit, are unlocked and are next in a performer's date order. Clips of the
performer you are with come first. If none of theirs fits, you get another
performer's clip, and the card says that it switches. If no new clip fits, you
see the shortest one with its length, and one you have watched before that does
fit.

Lengths are those of the video files; for loops it is the listening time still
missing. Prompts that are replayed or wait for you take extra time. Today's part
of a daily series is always shown, with a note if it takes longer. The limit is
off again on your next visit.

## Reward videos

Watch three clips in a row very well and you earn a reward video: a clip drawn
at random that asks nothing of you. "Very well" means at least 90% quality and
no missed prompt. A weaker clip starts the run again; clips you stop or fail
don't touch it, and neither do loops or test mode. The top of the choice screen
shows how far you are.

Press **Draw** to find out which clip it is. Once you start it, you can watch it
as often as you like until the next day begins (4:00, or your **Day starts
at (hour)** setting). There is no camera, no prompts, and you can pause and seek. Nothing is
counted. Until you start it, it waits for you.

To set it up, open **Skilltree > Setup > Tags**, pick the tag your reward clips
have and set its kind to **reward**. Under **Never as a reward** you can add tags
that keep a clip out. Only clips whose level is open to you are drawn; the
performers' date order doesn't matter here. Clips outside the tree have no
level and are always open. If none qualifies, your
reward is kept and the choice screen says why. Clips you completed before setting
this up don't count toward the run.

## Punishment videos

Fail three clips in a row and one more is drawn: a punishment video. Until you
pass it, Skilltree starts nothing else: no suggestions, no daily series, no reward,
no test mode. The choice screen shows how many you have failed.

A clip counts as failed when a rule ends it: you missed too much, too many
prompts or the script, were away too long, or declined to send coins. Stopping a
clip yourself never counts, and neither do loops, test mode or a camera that drops
out. Passing any clip sets the count back to zero.

The punishment is judged like any other clip but earns nothing. You can stop it
whenever you want and come back later; it stays until you pass it and never
gets easier. There is no way to switch it off meanwhile. If a prompt in it is never
recognised, correct or remove that prompt's marker in stash. A daily series can lose its run in that time, and the choice screen
tells you by when. Playing clips in stash itself isn't affected.

To set it up, open **Skilltree > Setup > Tags**, pick the tag your punishment clips
have and set its kind to **punishment**. **Failed clips in a row** changes the three.
Every clip with the tag can be drawn, whether its level is open or not, except loops
and clips with spend prompts. If there is none, you get no punishment.

## How a clip is going

The chip at the top right of a clip shows whether you are still going to pass:

- **On track:** a dot and your score, for example "max 97%", the share of the
  clip you can still reach.
- **Getting close:** a triangle and the rule with the least room, for example
  "Attention: 28 seconds left to lose".
- **About to fail:** a filled chip, for example "One more missed prompt fails
  this clip".

It only shows; it makes no sound and sends no nudge. Click it for the details.

Once you can't pass any more, the clip pauses and says why. **Keep watching**
plays on from there without checks: nothing is saved, and "Not counted" stays in
the corner. **Try again** starts the clip over, and **Back to choices** leaves it.
Coins you sent during the attempt stay in your balance. If replaying a missed
prompt can still save the clip, it isn't stopped. A low track score only warns,
and loops never stop, so their minutes are kept. Test mode doesn't stop either;
the chip says where a real clip would.

## Test the webcam checks

If a clip doesn't recognise something you do, open **Test the webcam**
(`/skilltree/webcam-test`). The link is under **Camera** at the top of the choice
screen, in its **Test mode**, in the tree page's **Setup** and in a clip's sensors
panel. **Calibrate strokes** (`/skilltree/stroke-camera`) is next to it. Press **Turn on the camera** and try the actions:

- **The picture** is mirrored and shows the points the camera found. Below it
  you see whether your face, body, hands, legs and feet are found, and how many
  pictures per second are analysed. A clip asks for 15 during a prompt. Most
  yoga poses need your legs and feet: if they are "not found", move back.
- **Each check** shows whether it is detected right now, and what is missing or
  the measured value with the limit it needs, for example "Hand to nose 1.8× ·
  needs 1.0× or less" (1× is as far away as still counts). Held actions show how
  long you have to hold them. Every detection is counted; **Reset counts**
  starts over.
- **Outlines in the picture** show where three checks look: the cheeks (slap),
  the lips (kiss) and the throat. They light up when the check sees the gesture.
- **Stroke speed:** while it detects stroking, the page shows about how many
  strokes per minute you make (there and back is one). Fast strokes need a high
  analysis rate: at 15 pictures per second it can tell up to about 240 a minute.
- **Too dark:** in a dark picture the points jump. The camera is then allowed to
  expose longer, and the page asks for more light, which helps most.
- **Wide picture** asks the camera for a 16:9 picture, in clips too. Most webcams
  then show more to the sides. If your camera has a wide-angle or fisheye
  setting, choose it in the camera's own software.
- **Two cameras:** connect a second one, for example at your side, and switch on
  **Camera 2**. Each check then goes by the camera that sees you more clearly,
  in clips too. Camera 1 should face you. Two cameras take twice the work, so
  watch the analysis rate (each is analysed in the background, beside the page); you can switch either one off.
- **3D pose:** with two cameras Skilltree also works out where your body is in
  space, and draws it from the front and the side. Nothing to calibrate: it
  lines the cameras up on your body in about a second, and again if you move
  one. Put Camera 2 at least 40° round from Camera 1, best straight to your side;
  both need to see your shoulders, arms and hips. It recognises strokes towards
  a camera, notices a hand that is only in line with your face, your other hand
  or your crotch, and judges yoga poses seen from the wrong side. A result it
  decided says **3D pose**. Switch it off to compare.
- **The groups** at the top show only some checks. If the analysis is slow, pick
  a group without strokes and hands: finding single fingers takes extra time.

**Stroke** needs at least one hand moving back and forth near the crotch, along
your body or, when the camera sees you from the side, outward from it. From the
front, a hand moving sideways doesn't count. Your shoulders and hips have to be
in the picture. It follows the wrist and the index and middle fingers of both
hands, so strokes with only the fingers count too, and you can switch hands.

**Slap** needs a hand that comes quickly from beside your face to a cheek and
goes back again; one that only passes by doesn't count. Only the movement counts, so a light pat is enough. A marker whose title ends in "×3"
asks for three; without a number one passes. **Kiss** needs pursed lips with your
face close to the camera or coming closer. **Hand on the throat** needs a hand
resting there for a moment, between chin and collarbones. All three need only your
face, shoulders and raised hand in the picture. The camera can't see depth: a hand
that moves in front of your cheek or throat without touching it counts too.

**Hug yourself** needs crossed arms with each hand on the opposite shoulder; the
upper arm is fine too. Either arm may be on top. Your shoulders and both hands
have to be in the picture: if one hand is hidden, the page says it can't tell.

**Hands off** needs both hands well away: about 21 cm from the crotch (where
the legs start) and 15 cm from the breasts, for an average torso. A hand
resting there doesn't count as off, even without stroking, and neither does a
hand the camera can't see.

The checks, limits and stroke camera calibration are the ones clips use. The
pictures stay in your browser, and nothing is recorded or saved. Prompts
answered by voice, an eye tracker or Toy Sync's sensor are not part of this page.

## Eye tracker on a second display

The tracker can be on any display, and no Tobii software is needed, so this
works on a Mac too. Move the browser window there and open
`/skilltree/calibrate`. The tracker has to know the size and position of its
display, and it forgets both when it is unplugged. Without them the page says
that the tracker isn't set up and doesn't start a calibration. Press **Set the
tracker up for this display**, drag the two lines above the marks on the
tracker and press **Write this to the tracker**. The marks are 18.4 cm apart,
so the lines give the display's size and where the tracker sits. The size can
also be entered by hand. This
changes the setup stored in the tracker itself, so it happens only on that
click. The values are kept in the browser for each display and written back on
connect when the tracker has lost its setup; a setup it still has is never
overwritten. If the tracker doesn't take the values, the page says so and lists
what was written and what the tracker holds.

Then calibrate. The line above **Start** shows live how steadily the tracker
sees each eye and how far away you are; get both to **ready** first. The dots start once the window fills the display, and a window
that changes while they run stops the calibration. When too few points work,
the page lists the reason for each: no eyes detected, eyes seen only briefly,
or a gaze too scattered. When the tracker refuses its own calibration, the page
says whether it saw your eyes, lists its answers for a report, and offers to
calibrate without that step. The tracker's own calibration is stored only when you
save the result. If you stop or it fails, the previous one is put back.
It is used again only with the display setup it was made with, so calibrate
again after changing that; one stored by version 0.11.0 or older isn't used any
more. **Forget the stored tracker calibration** removes the stored one.

The calibration remembers its display, so calibrate again after moving the
tracker or rearranging the displays. If the gaze is still off, open **Display
details** on that page and look at the middle of the display: the gaze on the
tracker's area should read about `0.5, 0.5`. If it doesn't, the tracker is set
up for another display.

## Spirals (Spiral Visualizer)

With the [Spiral Visualizer](https://github.com/rezreal/stash-spiral-visualizer)
plugin installed, audio-only clips play with a spiral over the player. While
one shows, an eye tracker expects your gaze at the **centre of the spiral**,
not just anywhere on the player; looking elsewhere warns and then pauses the
clip as looking away does. Blinks and short glances are fine. The top bar says
so when the spiral starts.

The whole player counts again while a prompt needs your eyes elsewhere, while
you spend coins or write a mail, in track clips, with MilkDrop visuals, and
when you switch the visuals off. Without an eye tracker, and with a headset's
head gaze, nothing changes. Spirals inside a video file aren't recognised.

While a clip tells you to close your eyes, your gaze isn't checked at all, with
or without a spiral.

## WebXR integration (head gaze in a VR headset)

Choose **VR headset (head gaze)** as the **Gaze source** to run the gaze
checks and attention in a VR headset (target: Pico Neo 3 / Pico 4 in the Pico
browser). The list is on `/skilltree/calibrate` and in the player's sensors
panel; it saves the plugin setting **Eye tracker** (`gazeSource`: `off`,
`tobii`, `webxr` or `mouse`), which can also be typed under Settings >
Plugins, and applies without a reload.

WebXR has no standard eye-tracking API and most Pico headsets have no eye
cameras, so this is **head gaze**: it follows where your head points, not your
eyes, and is coarser than a Tobii (the UI says "Head gaze").

The immersive session comes from the sibling plugin stash-webxr. Every XR
frame, the source (`src/gaze/webxr.ts`) intersects the viewer pose's forward
ray with the virtual screen. Hits on the screen's plane are emitted as
viewport CSS px. A hit up to one screen size past an edge is a valid
"looking away" sample. Missing the plane, being far off it, or having no pose
gives `valid: false`. The option `rayMode: "controller"` uses the primary
(right) controller's target ray, falling back to the head.

Without a running session the source reports `disconnected`, and attention
falls back to focus and activity, so it never pauses for a stalled tracker.
WebXR needs a secure context (HTTPS or localhost).

### Contract with stash-webxr

stash-webxr publishes this object, and Skilltree feature-detects it (it is
never required). Skilltree reads `window.stashXR` on connect, on the window
event `stashxr:ready`, and every 500 ms while it is absent.

```ts
interface Vec3 { x: number; y: number; z: number }

window.stashXR = {
  session: XRSession | null,          // the running immersive session
  refSpace: XRReferenceSpace | null,  // the space screen() and poses are in
  onSession(cb: (s: XRSession | null) => void): () => void, // start / end(null); returns unsubscribe
  onFrame(cb: (frame: XRFrame, refSpace: XRReferenceSpace) => void): () => void, // every XR frame
  screen(): {
    origin: Vec3,   // CENTRE of the panel showing the page, metres, in refSpace
    right: Vec3,    // along its width, left -> right (any length, normalised)
    up: Vec3,       // along its height, bottom -> top
    widthM: number,
    heightM: number,
    // the page area the panel shows, CSS px; default window.innerWidth x innerHeight.
    // Panel (0,0) top-left = viewport (0,0), so gaze maps 1:1 to DOM rects.
    viewport?: { width: number; height: number },
  } | null,         // null = no panel placed (gaze is invalid)
  // optional seam for real eye tracking: an eye-gaze pose (forward = -Z) when a
  // browser exposes one; wins over head gaze and is reported as signal "eyes"
  eyeGaze?(frame: XRFrame, refSpace: XRReferenceSpace): XRPose | null,
};
window.dispatchEvent(new Event("stashxr:ready"));
```

The panel faces the viewer along `right × up`. Samples carry
`status.space = "viewport"`, so the player applies only the stored affine
calibration, not the window-geometry mapping. The calibration screen at
`/skilltree/calibrate` can correct a constant head-vs-eye offset.

### Hand tracking: webcam action prompts in a headset

In a headset no webcam faces the viewer, so while an XR session **tracks
hands**, action prompts are judged from WebXR hand tracking and the head pose
instead of the webcam (`src/perception/xrViewer.ts` reads the frames,
`src/prompts/xrBody.ts` does the math). Each XR frame (at most 30 per second)
reads the viewer pose and, for every input source with an `XRHand`, the
joints `wrist`, `middle-finger-metacarpal` (palm), `thumb-tip`,
`index-finger-tip` and `middle-finger-tip` via `frame.getJointPose`. They
become the same `ViewerFrame`s the webcam produces, so the usual hold, share
and swing logic judges them:

| Action | From |
|---|---|
| `nod`, `shake_head` | head pitch / yaw (yaw unwrapped, so turning round is no swing) |
| `hand_raised` | a wrist at least 5 cm above eye height |
| `arms_up` | both wrists at least 25 cm above eye height |
| `hands_on_head` | both palms within 20 cm of the head centre, not below the eyes |
| `hands_together` | palms (or wrists) within 10 cm, in front of the chest |
| `hand_to_mouth` | a fingertip within 7 cm (or the palm within 11 cm) of the mouth |
| `sniff` | a fingertip within 5.5 cm of the nose tip (the lips are inside that, chin and cheeks are not); only the gesture counts, an empty hand passes |
| `stroking` | a wrist's up-down swings at the lap, body-relative (below) |
| `hands_off` | no such swings, and both wrists about 21 cm away from the crotch and 15 cm from the breasts |

For stroking, the hips aren't tracked. They are estimated 50 cm below a neck
point under and behind the eyes, smoothed over about 2 s so a nod doesn't
move them. Wrists are placed relative to that point in the webcam's units
(units of 0.38 m, y down), so `stroke.ts`'s hysteresis
detector runs unchanged. Its calibration is separate from the camera's and
kept in this browser (`skilltree.xrStrokeCalibration`). On
`/skilltree/stroke-camera`, **Calibrate in VR** arms the recording. You then
enter VR with stash-webxr, and once the hands are tracked a voice counts
down and asks for 5 s of stroking and 3 s of rest; the result is saved right
away. Without a calibration both hands are watched with default sizes.

Actions XR can't judge (eyes, mouth, `still`, `kneel`, `kneel_sit`, `stand`,
`lie_down`, the yoga poses) are **not checkable** while hand tracking runs.
Like webcam prompts without a camera, they are neither passed nor failed. A
moment when the hands are out of the headset's view counts as no evidence,
with the hint "Keep your hands where the headset can see them". Without hand
tracking, everything stays on the webcam path. The sensors panel shows a
**VR hands** row while an XR session runs.

Requirements:

- **Hand tracking on in the headset** (in the headset's own settings), with
  the controllers put down. Holding the controllers
  gives no `XRHand`.
- **The `hand-tracking` feature on the XR session.** stash-webxr already
  requests it as an optional feature (`OPTIONAL_FEATURES` in its
  `src/xr/capabilities.ts`: `local-floor`, `bounded-floor`, `hand-tracking`),
  and its XR capabilities readout shows whether it was granted. Skilltree
  uses the hands when `session.enabledFeatures` includes `hand-tracking`.
  If the browser doesn't list `enabledFeatures`, it uses them while a hand
  was seen in the last 2 s.
- **An XR session while the clip plays.** stash-webxr currently **ends its
  session when a scene is played**: the browser's fullscreen video player
  takes over. During a clip there is then no session, no hands and no head
  pose (head gaze has the same limit). Action prompts stay not checkable in
  a headset until a host keeps an immersive session running during playback,
  with the video shown inside it, and keeps publishing `session`, `refSpace`
  and `onFrame` on `window.stashXR` as above. Nothing else in the contract
  has to change.

### Watching in VR and AR

In a headset, a Skilltree clip can be watched inside stash-webxr's session.
**VR** shows only the video in a dark void, with no shelves, hall or console.
**AR** shows the video in your room through passthrough. The session keeps
running on stash's scene page as on the desktop: its locks, checks and writes
stay on stash's own `<video>`. stash-webxr only shows that element (focus
mode), plus Skilltree's HUD under it.

- **Starting:** pick the clip in Skilltree's choice screen in the headset's
  browser and press Watch. Finish any mic gate there, then press **Watch in
  VR** or **Watch in AR** in the session's top bar. Auto-fullscreen is
  skipped in a headset when stash-webxr can host the clip.
- **The HUD** (`src/xr/hud.ts`, `src/xr/hudModel.ts`) is a canvas showing
  the state, stashcoins, the score, the rule closest to failing, the active
  prompts, the pause, grace and spend alerts and the clip's end. Its buttons are
  Stop, Send / Decline (spend prompts), Keep watching (when a clip can't pass any
  more) and Try again. Writing a mail draft and going back to the choices only
  work on the page: take the headset off for those.
- **Gaze:** head gaze on the XR video screen is mapped through `frameRect`
  onto the page video's box, so attention and gaze-region checks use the same
  rectangles as on the desktop.

Contract additions, all optional and feature-detected; `version` stays 1:

```ts
interface StashXRScreen {
  // ...as above...
  content?: "console" | "video",   // absent = "console"
  // content "video": the rectangle of the video FRAME (source px) the viewport shows:
  // flat mono = the whole frame, SBS = the left eye's half, OU = the top half,
  // 180/360 stand-in = the crop ahead. Default: the whole frame.
  frameRect?: { x: number; y: number; width: number; height: number },
}
window.stashXR = {
  // ...as above...
  enter?(opts?: { mode?: "vr" | "ar" }): Promise<boolean>,  // from a click on the page
  supports?(): Promise<{ vr: boolean; ar: boolean }>,
  // focus mode: show this page's video alone (VR dark, AR passthrough), no
  // controls of its own; video() is read per frame (stash swaps elements). Returns release.
  focusVideo?(opts: { video: () => HTMLVideoElement | null; sceneId: string }): () => void,
  // a canvas quad under the video screen; texture re-uploaded after update();
  // trigger / pinch on it -> onSelect(x, y) in canvas px
  hud?(canvas: HTMLCanvasElement, opts?: { placement?: "below"; widthM?: number }): {
    update(): void; onSelect(cb: (x: number, y: number) => void): () => void; remove(): void;
  },
};
```

## Toy Sync's pressure sensor: edge and orgasm prompts

With the [Toy Sync](https://github.com/rezreal/stash-toy-sync) plugin and its
pressure sensor (DG-Lab Civet) connected, three action prompts are judged
from the sensor (`src/prompts/toyCheck.ts`, `src/integrations/toysync.ts`):

| Action | Passes when | Default window |
|---|---|---|
| `edge` | the edge is reached (Toy Sync takes an edge, or its contraction density reaches its threshold), and the hands come off after it: still stroking more than 2 s after the edge fails (allowing for the stroke tracker's lag of up to 2.5 s). Without a camera, or with the lap out of view, the edge alone passes | 60 s |
| `no_orgasm` | no orgasm is detected and the sensor reads for at least 60 % of the window | 60 s |
| `orgasm` | an orgasm is detected | 30 s |

An orgasm during `edge` fails it too. Without a sensor reading, these
prompts are not checkable: neither passed nor failed, like a webcam prompt
without a camera. While such a window is active, Skilltree tells Toy Sync
whether release is allowed (`toysync:edging`, source `skilltree`): allowed
during `orgasm`, denied during `edge` and `no_orgasm`, withdrawn after. This
only matters in Toy Sync's edging scenes, where a denied release holds the
toys back at the edge. Set the edge threshold in Toy Sync (*Finding your
threshold* in its README) before relying on `edge`.

## Deriving prompt markers from captions

`tools/extract_markers.py` reads each scene's captions from stash, asks a
**local** OpenAI-compatible model (LM Studio by default) for clear,
verifiable instructions, validates every candidate against the transcript,
and writes a review file. Nothing leaves your machine. Standard library only.

```bash
python3 tools/extract_markers.py --stash https://stash.lan/stash --insecure \
  extract --model <model id in LM Studio> --limit 3 -v
# review markers_review.jsonl, delete what you don't want, then:
python3 tools/extract_markers.py --stash https://stash.lan/stash --insecure \
  apply markers_review.jsonl --dry-run
```

Created markers carry the `Skilltree: auto-marker` tag for bulk review or
removal. Processed scenes get `st.markers_extracted_at` and are skipped on the
next run unless `--force` is given.

`apply` always creates markers and never compares with those already there, so
applying a full `--force` re-scan duplicates them. To look for one new action
in scenes already extracted, keep only that action. `--tag` limits the scan to
scenes with a tag (or its sub-tags):

```bash
python3 tools/extract_markers.py --stash https://stash.lan/stash --insecure \
  extract --model <model id in LM Studio> --tag <tag name> --actions sniff --force -o sniff.jsonl
```

`extract` appends to its output file and `apply` creates the markers again
each time, so use a new file per scan and apply it once.

## License

AGPL-3.0, like stash.
