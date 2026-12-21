import { test } from "node:test";
import assert from "node:assert/strict";
import { withGazeSource } from "../../src/player/gazeView.ts";
import { savePluginSettings } from "../../src/player/pluginSettingsSave.ts";
import { withRangeEdits } from "../../src/player/trackView.ts";
import type { StashClient } from "../../src/stash/client.ts";
import type { ConfigurePlugin } from "../../src/ui/pluginApi.ts";

const serving = (plugins: unknown): StashClient => ({
  gql: async <T>() => ({ configuration: { plugins } }) as T,
});

function recorder(): { configure: ConfigurePlugin; saved: unknown[] } {
  const saved: unknown[] = [];
  return { saved, configure: async (opts) => void saved.push(opts.variables) };
}

test("savePluginSettings: keeps every setting the server has", async () => {
  const { configure, saved } = recorder();
  await savePluginSettings(serving({ skilltree: { webcamRequired: false, sensorScale: 0.1, gazeSource: "tobii" } }), configure, (now) => withGazeSource(now, "webxr"));
  assert.deepEqual(saved, [
    { plugin_id: "skilltree", input: { webcamRequired: false, sensorScale: 0.1, gazeSource: "webxr" } },
  ]);
});

test("savePluginSettings: works when the plugin has no settings yet", async () => {
  const { configure, saved } = recorder();
  await savePluginSettings(serving({}), configure, (now) => withGazeSource(now, "mouse"));
  assert.deepEqual(saved, [{ plugin_id: "skilltree", input: { gazeSource: "mouse" } }]);
});

test("savePluginSettings: writes nothing when the settings can't be read", async () => {
  const { configure, saved } = recorder();
  const offline: StashClient = { gql: () => Promise.reject(new Error("offline")) };
  await assert.rejects(savePluginSettings(offline, configure, (now) => withGazeSource(now, "webxr")), /offline/);
  await assert.rejects(savePluginSettings(serving(undefined), configure, (now) => withGazeSource(now, "webxr")), /no plugin settings/);
  assert.deepEqual(saved, []);
});

test("savePluginSettings: a refused write rejects", async () => {
  const refuse: ConfigurePlugin = () => Promise.reject(new Error("denied"));
  await assert.rejects(savePluginSettings(serving({}), refuse, (now) => withGazeSource(now, "webxr")), /denied/);
});

test("savePluginSettings: writes nothing when the update throws", async () => {
  const { configure, saved } = recorder();
  // another tab set the maximum to 40 after this page loaded
  const client = serving({ skilltree: { sensorValidMax: 40 } });
  await assert.rejects(savePluginSettings(client, configure, (now) => withRangeEdits(now, { validMin: "50" })), /must be lower/);
  assert.deepEqual(saved, []);
});
