// Is the webcam picture too dark to analyse well? Pure.

export const LIGHT = {
  /** mean brightness (0..1) below this is too dark */
  darkBelow: 0.2,
  /** bright enough again above this */
  brightAbove: 0.26,
  /** dark this long before it counts, ms: cameras start dark */
  settleMs: 3000,
} as const;

/** Mean brightness 0..1 of RGBA pixels. */
export function meanBrightness(rgba: ArrayLike<number>): number | undefined {
  let sum = 0;
  let n = 0;
  for (let i = 0; i + 3 < rgba.length; i += 4) {
    sum += 0.2126 * rgba[i]! + 0.7152 * rgba[i + 1]! + 0.0722 * rgba[i + 2]!;
    n++;
  }
  return n ? sum / n / 255 : undefined;
}

/** Feed it the brightness now and then; returns whether the picture is too dark. */
export function createDarkMonitor(): (t: number, brightness: number) => boolean {
  let dark = false;
  let since: number | undefined;
  return (t, brightness) => {
    const other = dark ? brightness > LIGHT.brightAbove : brightness < LIGHT.darkBelow;
    if (!other) since = undefined;
    else if (t - (since ??= t) >= LIGHT.settleMs) {
      dark = !dark;
      since = undefined;
    }
    return dark;
  };
}
