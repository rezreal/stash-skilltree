import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { scene } from "../core/fixtures.ts";
import type { StashClient } from "../../src/stash/client.ts";
import { drawReward, settleRewards, startReward } from "../../src/play/rewardStore.ts";

type Fields = Record<string, unknown>;

/** A stash with one tag and scenes, applying custom_fields partial/remove. */
function fakeStash(tag: Fields) {
  const scenes = new Map<string, Fields>();
  const writes: { target: string; keys: string[] }[] = [];
  let fail: ((target: string) => boolean) | undefined;
  const client: StashClient = {
    async gql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
      if (!query.includes("mutation")) return { findTags: { tags: [{ id: "59", name: "Reward", custom_fields: { ...tag } }] } } as T;
      const { id, custom_fields: cf } = variables!.input as { id: string; custom_fields: { partial?: Fields; remove?: string[] } };
      const target = /sceneUpdate/.test(query) ? `scene ${id}` : `tag ${id}`;
      if (fail?.(target)) throw new Error("offline");
      writes.push({ target, keys: [...Object.keys(cf.partial ?? {}), ...(cf.remove ?? []).map((k) => `-${k}`)].sort() });
      const fields = target.startsWith("tag") ? tag : (scenes.get(id) ?? scenes.set(id, {}).get(id)!);
      Object.assign(fields, cf.partial);
      for (const k of cf.remove ?? []) delete fields[k];
      return { tagUpdate: { id, name: "Reward", custom_fields: { ...tag } } } as T;
    },
  };
  return { client, tag, scenes, writes, failOn: (f: typeof fail) => (fail = f) };
}

const T0 = "2026-01-01T00:00:00.000Z";
const good = (id: string, min: number) =>
  scene(id, [], { completedAt: new Date(Date.parse(T0) + min * 60_000).toISOString(), quality: 1, missedPrompts: 0 });
const three = [good("a", 1), good("b", 2), good("c", 3)];
const now = new Date(2026, 5, 15, 20, 0);
const voucher = { "st.kind": "reward", "st.reward_since": T0, "st.reward_run": 0, "st.reward_earned": 1 };

describe("settleRewards", () => {
  it("starts counting at startAt: older clips stay out", async () => {
    const s = fakeStash({ "st.kind": "reward" });
    const { state } = await settleRewards(s.client, "59", three, three[1].completedAt!);
    assert.deepEqual([state.run, s.tag["st.reward_since"]], [1, three[2].completedAt]);
  });
  it("the second tab finds the clips counted and writes nothing", async () => {
    const s = fakeStash({ "st.kind": "reward", "st.reward_since": T0 });
    await settleRewards(s.client, "59", three, T0);
    await settleRewards(s.client, "59", three, T0);
    assert.equal(s.tag["st.reward_earned"], 1);
    assert.equal(s.writes.length, 1);
  });
  it("a failed write is made up for by the next", async () => {
    const s = fakeStash({ "st.kind": "reward", "st.reward_since": T0 });
    s.failOn(() => true);
    await assert.rejects(settleRewards(s.client, "59", three.slice(0, 2), T0));
    s.failOn(undefined);
    await settleRewards(s.client, "59", three, T0);
    assert.equal(s.tag["st.reward_earned"], 1);
  });
});

describe("drawReward", () => {
  const scenes = [scene("a", []), scene("b", [])];
  const draw = (s: ReturnType<typeof fakeStash>, id: string | undefined, list = scenes) =>
    drawReward(s.client, "59", { scenes: list, now, dayStartHour: 4, pick: () => list.find((x) => x.id === id) });

  it("one draw per voucher: a second one leaves the stored clip", async () => {
    const s = fakeStash({ ...voucher });
    assert.equal((await draw(s, "a")).status, "drawn");
    assert.equal(s.scenes.get("a")?.["st.rewarded_at"], now.toISOString());
    assert.equal((await draw(s, "b")).status, "unchanged");
    assert.deepEqual([s.tag["st.reward_scene"], s.tag["st.reward_drawn"]], ["a", 1]);
  });
  it("without a voucher or a clip nothing is written", async () => {
    const none = fakeStash({ ...voucher, "st.reward_earned": 0 });
    assert.equal((await draw(none, "a")).status, "unchanged");
    const empty = fakeStash({ ...voucher });
    assert.equal((await draw(empty, undefined)).status, "empty");
    assert.equal(none.writes.length + empty.writes.length, 0);
  });
  it("the tag's write failing keeps the voucher; the scene's failing keeps the draw", async () => {
    const s = fakeStash({ ...voucher });
    s.failOn((t) => t.startsWith("tag"));
    await assert.rejects(draw(s, "a"));
    assert.equal(s.tag["st.reward_drawn"], undefined);
    assert.equal(s.scenes.size, 0);
    s.failOn((t) => t.startsWith("scene"));
    assert.equal((await draw(s, "a")).status, "drawn");
    assert.equal(s.tag["st.reward_scene"], "a");
  });
  it("the next voucher waits until the current reward's day is over", async () => {
    const s = fakeStash({ ...voucher, "st.reward_earned": 2 });
    await draw(s, "a");
    await startReward(s.client, "59", "a", now, 4);
    assert.equal((await draw(s, "b")).status, "unchanged");
    const next = await drawReward(s.client, "59", { scenes, now: new Date(2026, 5, 16, 5, 0), dayStartHour: 4, pick: () => scenes[1] });
    assert.equal(next.status, "drawn");
    assert.deepEqual([s.tag["st.reward_scene"], s.tag["st.reward_drawn"], s.tag["st.reward_started_at"]], ["b", 2, undefined]);
  });
  it("a waiting clip that left the tree is drawn again for free", async () => {
    const s = fakeStash({ ...voucher });
    await draw(s, "a");
    assert.equal((await draw(s, "b", [scenes[1]])).status, "drawn");
    assert.deepEqual([s.tag["st.reward_scene"], s.tag["st.reward_drawn"]], ["b", 1]);
  });
});

describe("watching a reward", () => {
  it("writes only the start of its day, once; then it is locked", async () => {
    const s = fakeStash({ ...voucher, "st.reward_drawn": 1, "st.reward_scene": "a" });
    const until = new Date(2026, 5, 16, 4, 0);
    const first = await startReward(s.client, "59", "a", now, 4);
    assert.ok(first.status === "open" && first.until.getTime() === until.getTime());
    assert.equal((await startReward(s.client, "59", "a", new Date(2026, 5, 16, 3, 0), 4)).status, "open");
    assert.equal((await startReward(s.client, "59", "a", until, 4)).status, "locked");
    assert.deepEqual(s.writes, [{ target: "tag 59", keys: ["st.reward_started_at"] }]);
  });
  it("another clip is locked, without a write", async () => {
    const s = fakeStash({ ...voucher, "st.reward_drawn": 1, "st.reward_scene": "a" });
    assert.equal((await startReward(s.client, "59", "b", now, 4)).status, "locked");
    assert.equal(s.writes.length, 0);
  });
  it("the player for it has no session, checks or writer behind it", () => {
    const src = readFileSync(new URL("../../src/session/RewardSession.tsx", import.meta.url), "utf8");
    for (const banned of [/useSkilltreeSession/, /writes\.ts/, /commit/i, /useChecks/, /prompts\//, /perception\//, /pauseLock|seekLock|rateLock/, /settle/, /\.gql/]) {
      assert.doesNotMatch(src, banned);
    }
  });
});
