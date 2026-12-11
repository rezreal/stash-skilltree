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

## WebXR integration (head gaze in a VR headset)

Set **Eye tracker** (`gazeSource`) to `webxr` to run the gaze checks and
attention in a VR headset (target: Pico Neo 3 / Pico 4 in the Pico
browser). WebXR has no standard eye-tracking API and most Pico headsets have
no eye cameras, so this is **head gaze**: it follows where your head points,
not your eyes, and is coarser than a Tobii (the UI says "Head gaze"). The
source (`src/gaze/webxr.ts`) has two paths:

1. **WebXR session** (from the sibling plugin stash-webxr). Every XR frame
   the viewer pose's forward ray is intersected with the virtual screen. Hits
   on the screen's plane are emitted as viewport CSS px. A hit up to one
   screen size past an edge is a valid "looking away" sample. Missing the
   plane, being far off it, or having no pose gives `valid: false`. Options:
   `rayMode: "controller"` uses the primary (right) controller's target ray,
   falling back to the head.
2. **Fullscreen video, no XR session** (the browser's own VR video player).
   If the browser fires `deviceorientation`, the head's yaw/pitch relative to
   where it pointed when fullscreen began is projected onto a flat screen
   90° wide (`fullscreenFovDeg`), centred in view. **Unverified on hardware.**

With neither path live, the source reports `disconnected` and attention falls
back to focus and activity, so it never pauses for a stalled tracker. Both
paths need a secure context (HTTPS or localhost), and so does WebXR itself.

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

## License

AGPL-3.0, like stash.
