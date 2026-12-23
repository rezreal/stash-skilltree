// The session HUD for watching in a headset (stash-webxr focus mode): what
// the desktop overlay shows over the video, drawn into a canvas that
// stash-webxr puts under the video screen (stashXR.hud). The page's own DOM
// isn't visible in an immersive session, so this is the viewer's only view
// of the session: state, coins, score, the active prompts, the pause / grace
// alert, and the few buttons that matter there (Stop, the spend prompt,
// Keep watching, Try again). Pure: a model, a layout, a renderer over a minimal 2D-context
// interface and a hit test, so all of it runs under node --test.

export type HudTone = "blue" | "orange" | "red" | "muted" | "gold" | "green";

export type HudAction = "stop" | "spend-accept" | "spend-decline" | "retry" | "keep-watching";

export interface HudButton {
  id: HudAction;
  label: string;
  tone?: HudTone;
  disabled?: boolean;
}

export interface HudPrompt {
  instruction: string;
  /** "Done", "Missed", "Replaying: try again" */
  status?: string;
  /** 0..1 */
  progress: number;
  /** seconds left, the share line or a pose hint */
  detail?: string;
  tone: HudTone;
}

export interface HudModel {
  /** test mode: nothing is saved */
  test: boolean;
  state: { label: string; tone: HudTone };
  /** danger: the clip is about to fail */
  notice?: { text: string; warning: boolean; danger?: boolean };
  /** formatted balance */
  coins: string;
  /** absent while nothing is scored (watching on after an early stop) */
  score?: { value: string; label: string; tone: HudTone };
  prompts: HudPrompt[];
  /** a pause, grace warning, spend prompt or the clip's end, big and centred */
  alert?: { title: string; detail?: string; tone: HudTone };
  buttons: HudButton[];
}

export const HUD_WIDTH = 1600;
export const HUD_HEIGHT = 640;

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface HudLayout {
  width: number;
  height: number;
  bar: Box;
  prompts: Box[];
  alert?: Box;
  buttons: { id: HudAction; box: Box; disabled: boolean }[];
}

const PAD = 32;
const BAR_H = 96;
const PROMPT_H = 104;
const BUTTON_H = 104;
const GAP = 20;

/** Where everything goes on a width × height canvas. */
export function layoutHud(model: HudModel, width = HUD_WIDTH, height = HUD_HEIGHT): HudLayout {
  const inner = width - 2 * PAD;
  const bar: Box = { x: PAD, y: PAD, w: inner, h: BAR_H };
  const buttonsY = height - PAD - BUTTON_H;
  const buttons: HudLayout["buttons"] = [];
  const n = model.buttons.length;
  if (n > 0) {
    const bw = Math.min(420, (inner - GAP * (n - 1)) / n);
    const total = bw * n + GAP * (n - 1);
    let x = PAD + (inner - total) / 2;
    for (const b of model.buttons) {
      buttons.push({ id: b.id, box: { x, y: buttonsY, w: bw, h: BUTTON_H }, disabled: !!b.disabled });
      x += bw + GAP;
    }
  }
  let y = bar.y + bar.h + GAP;
  const bottom = (n > 0 ? buttonsY : height - PAD) - GAP;
  let alert: Box | undefined;
  if (model.alert) {
    const h = Math.min(200, bottom - y);
    alert = { x: PAD, y, w: inner, h };
    y += h + GAP;
  }
  const prompts: Box[] = [];
  for (let i = 0; i < model.prompts.length && y + PROMPT_H <= bottom + GAP / 2; i++) {
    prompts.push({ x: PAD, y, w: inner, h: PROMPT_H });
    y += PROMPT_H + GAP;
  }
  return { width, height, bar, prompts, ...(alert ? { alert } : {}), buttons };
}

/** The enabled button under (x, y) in canvas px, if any. */
export function hitTestHud(layout: HudLayout, x: number, y: number): HudAction | undefined {
  for (const b of layout.buttons) {
    const { box } = b;
    if (!b.disabled && x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h) return b.id;
  }
  return undefined;
}

/** A stable key: redraw only when it changes. */
export function hudKey(model: HudModel): string {
  return JSON.stringify(model);
}

// --- drawing ---------------------------------------------------------------------------

/** The part of CanvasRenderingContext2D the renderer uses. */
export interface Ctx2D {
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  font: string;
  textAlign: CanvasTextAlign;
  textBaseline: CanvasTextBaseline;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  fillText(text: string, x: number, y: number): void;
  measureText(text: string): { width: number };
  beginPath(): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  fill(): void;
}

const TONE: Record<HudTone, string> = {
  blue: "#5aa9ff",
  orange: "#ffa94d",
  red: "#ff6b6b",
  muted: "#9aa4ad",
  gold: "#f5c542",
  green: "#51cf66",
};
const BG = "rgba(12,14,18,0.86)";
const PANEL = "rgba(255,255,255,0.07)";
const TEXT = "#eef2f5";
const SOFT = "#aab4bd";
const FONT = "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";

/** text cut with an ellipsis to fit maxW */
export function fitText(ctx: Pick<Ctx2D, "measureText">, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  let lo = 0, hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (ctx.measureText(text.slice(0, mid) + "…").width <= maxW) lo = mid;
    else hi = mid - 1;
  }
  return lo > 0 ? text.slice(0, lo).trimEnd() + "…" : "…";
}

function text(ctx: Ctx2D, s: string, x: number, y: number, maxW: number, px: number, color: string, weight = 400, align: CanvasTextAlign = "left"): number {
  ctx.font = `${weight} ${px}px ${FONT}`;
  ctx.fillStyle = color;
  ctx.textAlign = align;
  const t = fitText(ctx, s, maxW);
  ctx.fillText(t, x, y);
  return ctx.measureText(t).width;
}

function dot(ctx: Ctx2D, x: number, y: number, r: number, color: string): void {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/** Draws the model into the layout's canvas size (clears it first). */
export function drawHud(ctx: Ctx2D, model: HudModel, layout: HudLayout): void {
  const { width, height, bar } = layout;
  ctx.clearRect(0, 0, width, height);
  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, width, height);
  ctx.textBaseline = "middle";

  // top bar: [TEST] ● state   notice …   coins   score
  ctx.fillStyle = PANEL;
  ctx.fillRect(bar.x, bar.y, bar.w, bar.h);
  const cy = bar.y + bar.h / 2;
  let x = bar.x + 24;
  if (model.test) {
    x += text(ctx, "TEST", x, cy, 120, 30, TONE.orange, 700) + 24;
  }
  dot(ctx, x + 10, cy, 10, TONE[model.state.tone]);
  x += 32;
  x += text(ctx, model.state.label, x, cy, 420, 38, TEXT, 600) + 32;
  const right = bar.x + bar.w - 24;
  const scoreW = model.score ? text(ctx, model.score.value, right, cy, 260, 36, TONE[model.score.tone], 700, "right") + 40 : 0;
  const coinsRight = right - scoreW;
  const coinsW = text(ctx, `${model.coins} coins`, coinsRight, cy, 300, 34, TONE.gold, 600, "right");
  if (model.notice) {
    const maxW = coinsRight - coinsW - 32 - x;
    if (maxW > 80) text(ctx, model.notice.text, x, cy, maxW, 30, model.notice.danger ? TONE.red : model.notice.warning ? TONE.orange : SOFT, model.notice.danger ? 700 : 500);
  }

  if (layout.alert && model.alert) {
    const a = layout.alert;
    const color = TONE[model.alert.tone];
    ctx.fillStyle = PANEL;
    ctx.fillRect(a.x, a.y, a.w, a.h);
    ctx.fillStyle = color;
    ctx.fillRect(a.x, a.y, 10, a.h);
    const mid = a.x + a.w / 2;
    if (model.alert.detail) {
      text(ctx, model.alert.title, mid, a.y + a.h * 0.38, a.w - 80, 54, color, 700, "center");
      text(ctx, model.alert.detail, mid, a.y + a.h * 0.72, a.w - 80, 34, SOFT, 500, "center");
    } else {
      text(ctx, model.alert.title, mid, a.y + a.h / 2, a.w - 80, 54, color, 700, "center");
    }
  }

  layout.prompts.forEach((box, i) => {
    const p = model.prompts[i];
    if (!p) return;
    const color = TONE[p.tone];
    ctx.fillStyle = PANEL;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    const statusW = p.status ? text(ctx, p.status, box.x + box.w - 24, box.y + 36, 360, 30, color, 700, "right") + 24 : 0;
    text(ctx, p.instruction, box.x + 24, box.y + 36, box.w - 48 - statusW, 38, TEXT, 600);
    if (p.detail) text(ctx, p.detail, box.x + box.w - 24, box.y + 76, 520, 26, SOFT, 500, "right");
    const barW = box.w - 48 - (p.detail ? 560 : 0);
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.fillRect(box.x + 24, box.y + 72, barW, 10);
    ctx.fillStyle = color;
    ctx.fillRect(box.x + 24, box.y + 72, barW * Math.min(1, Math.max(0, p.progress)), 10);
  });

  for (const lb of layout.buttons) {
    const b = model.buttons.find((m) => m.id === lb.id);
    if (!b) continue;
    const { box } = lb;
    const color = b.disabled ? TONE.muted : TONE[b.tone ?? "muted"];
    ctx.fillStyle = PANEL;
    ctx.fillRect(box.x, box.y, box.w, box.h);
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.strokeRect(box.x + 2, box.y + 2, box.w - 4, box.h - 4);
    text(ctx, b.label, box.x + box.w / 2, box.y + box.h / 2, box.w - 32, 38, b.disabled ? SOFT : TEXT, 600, "center");
  }
}
