import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { promptRow, sessionHudModel, type SessionHudInput } from "../../src/xr/hudModel.ts";
import type { BannerView } from "../../src/checks/wording.ts";

const BASE: SessionHudInput = {
  test: false,
  phase: { label: "Watching", tone: "blue" },
  coins: "120",
  chip: { value: "max 93%", label: "attention", tone: "blue" },
  banners: [],
  stopLabel: "Stop",
  canStop: true,
  canRetry: true,
};

describe("sessionHudModel", () => {
  it("a running clip: state, Stop, no alert", () => {
    const m = sessionHudModel(BASE);
    assert.equal(m.alert, undefined);
    assert.deepEqual(m.buttons, [{ id: "stop", label: "Stop", tone: "red", disabled: false }]);
    assert.equal(m.state.label, "Watching");
  });

  it("inattention beats grace and shows the abort countdown", () => {
    const m = sessionHudModel({ ...BASE, grace: "Look back", inattention: { title: "Paused: you looked away", back: "Look back at the video", abortInSec: 75.2 } });
    assert.equal(m.alert?.title, "Paused: you looked away");
    assert.equal(m.alert?.detail, "Look back at the video · aborts in 1:16");
    assert.equal(m.alert?.tone, "red");
  });

  it("grace alone is an orange warning", () => {
    assert.equal(sessionHudModel({ ...BASE, grace: "Look back at the video" }).alert?.tone, "orange");
  });

  it("a spend prompt offers Send and Decline (Send only when affordable)", () => {
    const m = sessionHudModel({ ...BASE, spend: { amount: "50", balanceAfter: "70", leftSec: 9.5, affordable: true } });
    assert.deepEqual(m.buttons.map((b) => b.id), ["spend-accept", "spend-decline", "stop"]);
    assert.match(m.alert!.detail!, /70 · decide within 10 s/);
    const poor = sessionHudModel({ ...BASE, spend: { amount: "500", balanceAfter: "-380", leftSec: 9, affordable: false } });
    assert.deepEqual(poor.buttons.map((b) => b.id), ["spend-decline", "stop"]);
  });

  it("aborted: reason and Try again, no Stop and no prompts", () => {
    const banner: BannerView = { spec: {} as BannerView["spec"], tone: "active", instruction: "x", progress: 0, progressLabel: "" };
    const m = sessionHudModel({ ...BASE, banners: [banner], aborted: { reason: "You looked away too long." } });
    assert.equal(m.alert?.detail, "You looked away too long.");
    assert.deepEqual(m.buttons.map((b) => b.id), ["retry"]);
    assert.deepEqual(m.prompts, []);
  });

  it("complete: no buttons", () => {
    const m = sessionHudModel({ ...BASE, complete: { title: "Clip complete" } });
    assert.equal(m.alert?.title, "Clip complete");
    assert.deepEqual(m.buttons, []);
  });

  it("Stop is disabled while saving", () => {
    assert.equal(sessionHudModel({ ...BASE, canStop: false }).buttons[0]!.disabled, true);
  });
});

describe("promptRow", () => {
  const spec = {} as BannerView["spec"];
  it("active prompts show the seconds left; hints and notes win", () => {
    assert.equal(promptRow({ spec, tone: "active", instruction: "Nod", progress: 0.2, progressLabel: "", secondsLeft: 3.2 }).detail, "4 s");
    assert.equal(promptRow({ spec, tone: "active", instruction: "Kneel", progress: 0, progressLabel: "", hint: "Sit back", secondsLeft: 3 }).detail, "Sit back");
    const done = promptRow({ spec, tone: "passed", instruction: "Nod", progress: 1, progressLabel: "", status: "Done", secondsLeft: 1 });
    assert.equal(done.tone, "green");
    assert.equal(done.status, "Done");
    assert.equal(done.detail, undefined);
  });
});
