import { test } from "node:test";
import assert from "node:assert/strict";
import { saveGazeSource } from "../../src/player/gazeSourceSave.ts";
import type { StashClient } from "../../src/stash/client.ts";
import type { ConfigurePlugin } from "../../src/ui/pluginApi.ts";

const serving = (plugins: unknown): StashClient => ({
  gql: async <T>() => ({ configuration: { plugins } }) as T,
});

function recorder(): { configure: ConfigurePlugin; saved: unknown[] } {
  const saved: unknown[] = [];
  return { saved, configure: async (opts) => void saved.push(opts.variables) };
}

test("saveGazeSource: keeps every setting the server has", async () => {
  const { configure, saved } = recorder();
  await saveGazeSource(serving({ skilltree: { webcamRequired: false, sensorScale: 0.1, gazeSource: "tobii" } }), configure, "webxr");
  assert.deepEqual(saved, [
    { plugin_id: "skilltree", input: { webcamRequired: false, sensorScale: 0.1, gazeSource: "webxr" } },
  ]);
});

test("saveGazeSource: works when the plugin has no settings yet", async () => {
  const { configure, saved } = recorder();
  await saveGazeSource(serving({}), configure, "mouse");
  assert.deepEqual(saved, [{ plugin_id: "skilltree", input: { gazeSource: "mouse" } }]);
});

test("saveGazeSource: writes nothing when the settings can't be read", async () => {
  const { configure, saved } = recorder();
  const offline: StashClient = { gql: () => Promise.reject(new Error("offline")) };
  await assert.rejects(saveGazeSource(offline, configure, "webxr"), /offline/);
  await assert.rejects(saveGazeSource(serving(undefined), configure, "webxr"), /no plugin settings/);
  assert.deepEqual(saved, []);
});

test("saveGazeSource: a refused write rejects", async () => {
  const refuse: ConfigurePlugin = () => Promise.reject(new Error("denied"));
  await assert.rejects(saveGazeSource(serving({}), refuse, "webxr"), /denied/);
});
