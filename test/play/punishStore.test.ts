import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scene } from "../core/fixtures.ts";
import type { SceneInput } from "../../src/core/types.ts";
import type { StashClient } from "../../src/stash/client.ts";
import { markFailed, passPunishment, redrawPunishment, settlePunishments } from "../../src/play/punishStore.ts";

type Fields = Record<string, unknown>;

/** A stash with one tag and scenes, applying custom_fields partial/remove. */
function fakeStash(tag: Fields) {
  const scenes = new Map<string, Fields>();
  const writes: string[] = [];
  let fail: ((target: string) => boolean) | undefined;
  const client: StashClient = {
    async gql<T>(query: string, variables?: Record<string, unknown>): Promise<T> {
      if (!query.includes("mutation")) return { findTags: { tags: [{ id: "90", custom_fields: { ...tag } }] } } as T;
      const { id, custom_fields: cf } = variables!.input as { id: string; custom_fields: { partial?: Fields; remove?: string[] } };
      const target = /sceneUpdate/.test(query) ? `scene ${id}` : "tag";
      if (fail?.(target)) throw new Error("offline");
      writes.push(target);
      const fields = target === "tag" ? tag : (scenes.get(id) ?? scenes.set(id, {}).get(id)!);
      Object.assign(fields, cf.partial);
      for (const k of cf.remove ?? []) delete fields[k];
      return { tagUpdate: { id } } as T;
    },
  };
  return { client, tag, scenes, writes, failOn: (f: typeof fail) => (fail = f) };
}

const T0 = "2026-01-01T00:00:00.000Z";
const at = (min: number) => new Date(Date.parse(T0) + min * 60_000).toISOString();
const failed = (id: string, min: number) => scene(id, [], { failedAt: at(min) });
const three = [failed("a", 1), failed("b", 2), failed("c", 3), scene("p", ["90"])];
const now = new Date(at(4));
const fresh = () => fakeStash({ "st.kind": "punishment", "st.punish_since": T0 });

const settle = (s: ReturnType<typeof fakeStash>, scenes: SceneInput[], pick: string | undefined = "p", exists = true) =>
  settlePunishments(s.client, "90", {
    scenes,
    startAt: at(0),
    now,
    pick: (not) => (pick !== not ? scenes.find((x) => x.id === pick) : undefined),
    exists: async () => exists,
  });

describe("settlePunishments", () => {
  it("counts, and draws with the last fail in one write; a reload can't draw again", async () => {
    const s = fresh();
    assert.equal((await settle(s, three.slice(0, 2))).fails, 2);
    const drawn = await settle(s, three);
    assert.deepEqual([drawn.sceneId, s.tag["st.punish_scene"], s.tag["st.punish_fails"]], ["p", "p", 0]);
    assert.equal(s.scenes.get("p")?.["st.punished_at"], now.toISOString());
    const n = s.writes.length;
    assert.equal((await settle(s, three, "a")).sceneId, "p");
    assert.equal(s.writes.length, n);
  });
  it("the limit is the tag's", async () => {
    const s = fresh();
    s.tag["st.punish_after"] = 1;
    assert.equal((await settle(s, [failed("a", 1), scene("p", [])])).sceneId, "p");
  });
  it("without a clip there is no punishment and the count starts again", async () => {
    const s = fresh();
    const st = await settle(s, three, "nothing");
    assert.deepEqual([st.sceneId, st.fails, st.since], [undefined, 0, now.toISOString()]);
    assert.equal((await settle(s, three)).fails, 0);
  });
  it("older fails stay out when counting begins", async () => {
    const s = fakeStash({ "st.kind": "punishment" });
    const st = await settlePunishments(s.client, "90", { scenes: three, startAt: at(2.5), now, pick: () => undefined, exists: async () => true });
    assert.equal(st.fails, 1);
  });
  it("a failed tag write is made up for", async () => {
    const s = fresh();
    s.failOn(() => true);
    await assert.rejects(settle(s, three));
    s.failOn(undefined);
    assert.equal((await settle(s, three)).sceneId, "p");
  });
  it("a deleted clip is drawn again, or lifted; one this tab just doesn't know stays", async () => {
    const open = () => Object.assign(fresh(), {});
    const a = open();
    a.tag["st.punish_scene"] = "gone";
    assert.equal((await settle(a, three, "p", true)).sceneId, "gone");
    assert.equal((await settle(a, three, "p", false)).sceneId, "p");
    const b = open();
    b.tag["st.punish_scene"] = "gone";
    assert.equal((await settle(b, three, "nothing", false)).sceneId, undefined);
    assert.equal("st.punish_scene" in b.tag, false);
  });
});

describe("the open punishment", () => {
  const open = () => fakeStash({ "st.punish_since": T0, "st.punish_scene": "p", "st.punish_drawn_at": T0 });
  it("passing it lifts it, and what failed meanwhile doesn't count", async () => {
    const s = open();
    await passPunishment(s.client, "90", "p", now);
    assert.deepEqual(s.tag, { "st.punish_since": now.toISOString(), "st.punish_fails": 0 });
    assert.equal((await settle(s, three)).fails, 0);
    assert.deepEqual(s.writes, ["tag"]);
  });
  it("another clip can't pass it or change it", async () => {
    const s = open();
    assert.equal((await passPunishment(s.client, "90", "x", now)).sceneId, "p");
    await redrawPunishment(s.client, "90", "x", () => scene("y", []), now);
    assert.equal(s.writes.length, 0);
  });
  it("a clip that doesn't play is replaced", async () => {
    const s = open();
    let not: string | undefined;
    const st = await redrawPunishment(s.client, "90", "p", (n) => ((not = n), scene("q", [])), now);
    assert.deepEqual([not, st.sceneId, s.tag["st.punish_scene"]], ["p", "q", "q"]);
  });
});

it("a failed attempt writes only st.failed_at", async () => {
  const s = fresh();
  await markFailed(s.client, "a", at(1));
  assert.deepEqual([...s.scenes], [["a", { "st.failed_at": at(1) }]]);
});
