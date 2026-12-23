import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { emptyPoolText, rewardStepText, rewardTimeLeft } from "../../src/player/rewardView.ts";
import type { RewardStep } from "../../src/play/rewards.ts";
import { rewardHudModel } from "../../src/xr/hudModel.ts";

const stepOf = (over: Partial<RewardStep>): RewardStep => ({
  sceneId: "1", completedAt: "", quality: 1, missedPrompts: 0, before: 0, run: 1, voucher: false, ...over,
});

describe("reward texts", () => {
  it("time left", () => {
    const until = new Date(1_000_000_000);
    const left = (min: number) => rewardTimeLeft(until, until.getTime() - min * 60_000);
    assert.deepEqual([left(312), left(12), left(0.5)], ["5 h 12 min", "12 min", "less than a minute"]);
  });
  it("the summary says what the clip did to the run", () => {
    assert.match(rewardStepText(stepOf({ before: 1, run: 2 })), /2 of 3/);
    assert.match(rewardStepText(stepOf({ before: 2, run: 0, voucher: true })), /earned a reward/);
    assert.match(rewardStepText(stepOf({ before: 2, run: 0, quality: 0.899 })), /starts again: quality 89%, needs 90%/);
    assert.match(rewardStepText(stepOf({ before: 0, run: 0, missedPrompts: 2 })), /2 missed prompts/);
  });
  it("says why the pool is empty", () => {
    assert.match(emptyPoolText({ tagged: 0, excluded: 0 }), /No clip/);
    assert.match(emptyPoolText({ tagged: 2, excluded: 2 }), /excluded/);
    assert.match(emptyPoolText({ tagged: 3, excluded: 2 }), /^1 reward clip in your tree, but none is open/);
  });
  it("the headset shows the label, no score and no Stop", () => {
    const m = rewardHudModel({ coins: "5", openUntil: "04:00" });
    assert.equal(m.state.label, "Reward · nothing is counted");
    assert.deepEqual([m.buttons, m.prompts, m.alert], [[], [], undefined]);
    assert.deepEqual(rewardHudModel({ coins: "5", openUntil: "04:00", end: "finished" }).buttons.map((b) => b.id), ["retry"]);
    assert.deepEqual(rewardHudModel({ coins: "5", end: "locked" }).buttons, []);
  });
});
