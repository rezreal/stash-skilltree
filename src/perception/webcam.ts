// Opening the webcam / microphone with errors the UI can explain.
// getUserMedia only exists in secure contexts: https, or http://localhost.

import { classifyMediaError, unavailableMediaError } from "./errors.ts";
import type { MediaKind } from "./errors.ts";

/** getUserMedia with PerceptionError rejections (see errors.ts for codes). */
export async function getMedia(constraints: MediaStreamConstraints, kind: MediaKind): Promise<MediaStream> {
  const secure = typeof window === "undefined" ? true : window.isSecureContext !== false;
  const md = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  if (!md || typeof md.getUserMedia !== "function") throw unavailableMediaError(kind, secure);
  try {
    return await md.getUserMedia(constraints);
  } catch (err) {
    throw classifyMediaError(err, kind, secure);
  }
}

export interface WebcamOptions {
  /** ideal capture width (default 640; height follows the camera's aspect) */
  width?: number;
  deviceId?: string;
  /** ask for a 16:9 picture: most webcams crop the sides for the usual 4:3 one */
  wide?: boolean;
}

function videoConstraints(opts: WebcamOptions): MediaTrackConstraints {
  const width = opts.width ?? 640;
  return {
    width: { ideal: width },
    ...(opts.wide ? { height: { ideal: Math.round((width * 9) / 16) }, aspectRatio: { ideal: 16 / 9 } } : {}),
    frameRate: { ideal: 30, max: 30 },
  };
}

/**
 * Lets the camera take fewer pictures per second, so that its
 * automatic exposure can gather light longer in the dark. Brightness and
 * exposure controls are left alone: cameras keep those for other apps.
 */
export async function allowLongExposure(stream: MediaStream, opts: WebcamOptions = {}): Promise<void> {
  const video = { ...videoConstraints(opts), frameRate: { ideal: 15, max: 15 } };
  await Promise.all(stream.getVideoTracks().map((t) => t.applyConstraints(video).catch(() => undefined)));
}

/** Front camera at ~640 px wide, no audio. */
export function openWebcam(opts: WebcamOptions = {}): Promise<MediaStream> {
  const video = videoConstraints(opts);
  if (opts.deviceId) video.deviceId = { exact: opts.deviceId };
  else video.facingMode = "user";
  return getMedia({ video, audio: false }, "camera");
}

/** Stops every track so the camera / mic indicator goes off. */
export function stopStream(stream: MediaStream | null | undefined): void {
  if (!stream) return;
  for (const t of stream.getTracks()) {
    try {
      t.stop();
    } catch {
      // already stopped
    }
  }
}
