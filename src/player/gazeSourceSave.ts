// Saving the gazeSource setting. configurePlugin replaces the plugin's whole
// settings map, so the settings are read from the server right before the
// write: the page's cached copy is empty until stash's configuration has
// loaded, and stale when another tab changed something. When that read fails
// nothing is written.
import type { GazeSettings } from "../gaze/types.ts";
import type { StashClient } from "../stash/client.ts";
import { PLUGIN_ID, type ConfigurePlugin } from "../ui/pluginApi.ts";
import { withGazeSource } from "./gazeView.ts";

const PLUGIN_SETTINGS_QUERY = `query SkilltreePluginSettings($include: [ID!]) {
  configuration { plugins(include: $include) }
}`;

interface PluginSettingsResult {
  configuration: { plugins: Record<string, Record<string, unknown> | null | undefined> };
}

/** this plugin's settings as the server has them now ({} when none were ever saved) */
export async function fetchPluginSettings(client: StashClient): Promise<Record<string, unknown>> {
  const data = await client.gql<PluginSettingsResult>(PLUGIN_SETTINGS_QUERY, { include: [PLUGIN_ID] });
  const plugins = data.configuration?.plugins;
  if (!plugins) throw new Error("stash returned no plugin settings");
  return plugins[PLUGIN_ID] ?? {};
}

/** sets gazeSource and keeps every other setting; rejects when reading or writing fails */
export async function saveGazeSource(
  client: StashClient,
  configurePlugin: ConfigurePlugin,
  source: GazeSettings["source"],
): Promise<void> {
  const current = await fetchPluginSettings(client);
  await configurePlugin({ variables: { plugin_id: PLUGIN_ID, input: withGazeSource(current, source) } });
}
