// Saving plugin settings from the play screens. configurePlugin replaces the
// plugin's whole settings map, so the settings are read from the server right
// before the write: the page's cached copy is stale when another tab changed
// something. When that read fails nothing is written.
import type { StashClient } from "../stash/client.ts";
import { PLUGIN_ID, type ConfigurePlugin } from "../ui/pluginApi.ts";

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

/**
 * Saves what `update` makes of the server's current settings (it returns the
 * whole map). Rejects, with nothing written, when reading or `update` fails.
 */
export async function savePluginSettings(
  client: StashClient,
  configurePlugin: ConfigurePlugin,
  update: (current: Record<string, unknown>) => Record<string, unknown>,
): Promise<void> {
  const input = update(await fetchPluginSettings(client));
  await configurePlugin({ variables: { plugin_id: PLUGIN_ID, input } });
}
