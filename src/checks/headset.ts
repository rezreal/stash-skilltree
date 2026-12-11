// Is this page open in a VR headset's own browser? Such a headset has no
// camera pointed at the viewer (the passthrough cameras look outwards and
// aren't offered to pages as a webcam), so the camera gate and webcam
// presence can't work there; the session runs without them. Pure (the user
// agent is passed in); detectVrHeadset() reads the browser's.
//
// Known by the user agent: Meta Quest (Oculus Browser, Horizon browser),
// Pico, Wolvic (formerly Firefox Reality), HTC Vive Wave / Focus. Apple
// Vision Pro's Safari sends a desktop Mac user agent and isn't recognised.

const HEADSET_UA = [
  /OculusBrowser/i,
  /\bQuest\b/i,
  /\bPico\b/i,
  /PicoBrowser/i,
  /\bWolvic\b/i,
  /Firefox Reality/i,
  /\bVive\b/i,
  /\bVR\b.*\bMobile\b/i,
];

export function isVrHeadset(userAgent: string | undefined): boolean {
  if (!userAgent) return false;
  return HEADSET_UA.some((re) => re.test(userAgent));
}

/** isVrHeadset for this browser (false outside a browser) */
export function detectVrHeadset(): boolean {
  return typeof navigator !== "undefined" && isVrHeadset(navigator.userAgent);
}
