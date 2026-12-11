import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { drawHud, fitText, hitTestHud, hudKey, layoutHud, HUD_HEIGHT, HUD_WIDTH, type Ctx2D, type HudModel } from "../../src/xr/hud.ts";

const BASE: HudModel = {
  test: false,
  state: { label: "Watching", tone: "blue" },
  coins: "120",
  score: { value: "max 93%", label: "attention", tone: "blue" },
  prompts: [],
  buttons: [{ id: "stop", label: "Stop", tone: "red" }],
};

/** records fillText calls; every character is 10 px wide */
class FakeCtx implements Ctx2D {
  fillStyle: string = "";
  strokeStyle: string = "";
  lineWidth = 1;
  font = "";
  textAlign: CanvasTextAlign = "left";
  textBaseline: CanvasTextBaseline = "alphabetic";
  texts: { text: string; x: number; y: number }[] = [];
  clearRect() {}
  fillRect() {}
  strokeRect() {}
  fillText(text: string, x: number, y: number) {
    this.texts.push({ text, x, y });
  }
  measureText(text: string) {
    return { width: text.length * 10 };
  }
  beginPath() {}
  arc() {}
  fill() {}
}

describe("layoutHud / hitTestHud", () => {
  it("puts the buttons at the bottom, centred, and hit-tests them", () => {
    const m: HudModel = { ...BASE, buttons: [{ id: "spend-accept", label: "Send" }, { id: "spend-decline", label: "Decline" }] };
    const l = layoutHud(m);
    assert.equal(l.buttons.length, 2);
    const [a, b] = l.buttons;
    assert.ok(a!.box.y + a!.box.h <= HUD_HEIGHT);
    assert.ok(Math.abs(a!.box.x - (HUD_WIDTH - (b!.box.x + b!.box.w))) < 1e-9, "centred");
    assert.equal(hitTestHud(l, a!.box.x + 5, a!.box.y + 5), "spend-accept");
    assert.equal(hitTestHud(l, b!.box.x + b!.box.w - 1, b!.box.y + b!.box.h - 1), "spend-decline");
    assert.equal(hitTestHud(l, 5, 5), undefined);
  });

  it("disabled buttons can't be hit", () => {
    const l = layoutHud({ ...BASE, buttons: [{ id: "stop", label: "Stop", disabled: true }] });
    const b = l.buttons[0]!.box;
    assert.equal(hitTestHud(l, b.x + 10, b.y + 10), undefined);
  });

  it("the alert goes under the bar; prompts that don't fit are left out", () => {
    const prompt = { instruction: "Look at the eyes", progress: 0.5, tone: "blue" as const };
    const l = layoutHud({ ...BASE, alert: { title: "Paused", tone: "red" }, prompts: [prompt, prompt, prompt, prompt] });
    assert.ok(l.alert && l.alert.y >= l.bar.y + l.bar.h);
    assert.ok(l.prompts.length >= 1 && l.prompts.length < 4);
    for (const p of l.prompts) assert.ok(p.y + p.h <= l.buttons[0]!.box.y);
  });
});

describe("fitText", () => {
  it("cuts with an ellipsis to fit", () => {
    const ctx = new FakeCtx();
    assert.equal(fitText(ctx, "short", 100), "short");
    const cut = fitText(ctx, "a long instruction text", 100);
    assert.ok(cut.endsWith("…"));
    assert.ok(ctx.measureText(cut).width <= 100);
    assert.equal(fitText(ctx, "abc", 5), "…");
  });
});

describe("drawHud", () => {
  it("draws the state, coins, score, prompts, alert and buttons", () => {
    const ctx = new FakeCtx();
    const m: HudModel = {
      ...BASE,
      test: true,
      notice: { text: "Look back", warning: true },
      prompts: [{ instruction: "Say the phrase", status: "Done", progress: 1, detail: "3 s", tone: "green" }],
      alert: { title: "Paused: you looked away", detail: "aborts in 20 s", tone: "red" },
    };
    drawHud(ctx, m, layoutHud(m));
    const all = ctx.texts.map((t) => t.text);
    for (const s of ["TEST", "Watching", "120 coins", "max 93%", "Look back", "Say the phrase", "Done", "3 s", "Paused: you looked away", "aborts in 20 s", "Stop"]) {
      assert.ok(all.includes(s), `${s} in ${JSON.stringify(all)}`);
    }
  });

  it("hudKey changes only with the model", () => {
    assert.equal(hudKey(BASE), hudKey({ ...BASE }));
    assert.notEqual(hudKey(BASE), hudKey({ ...BASE, coins: "121" }));
  });
});
