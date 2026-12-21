// Picks the gaze source (the gazeSource plugin setting) from a list, on the
// calibrate page and in the player's sensors panel. Stash shows a STRING
// setting as a free text box, so choosing "webxr" there meant typing it.
// Saved through stash's configurePlugin mutation (pluginSettingsSave.ts), which
// makes stash reload its configuration; the shared source in useGaze then
// follows the new setting by itself. When this stash has no configurePlugin,
// says what to type in the settings.
import type { GazeSettings } from "../gaze/types.ts";
import { createClient } from "../stash/client.ts";
import { useConfigurePlugin, usePluginSettings } from "../ui/pluginApi.ts";
import { errorText } from "./common.tsx";
import { GAZE_SOURCE_OPTIONS, gazeSettings, isGazeSource, withGazeSource } from "./gazeView.ts";
import { savePluginSettings } from "./pluginSettingsSave.ts";

export function GazeSourcePicker(props: { className?: string }) {
  const current = gazeSettings(usePluginSettings()).source;
  const configurePlugin = useConfigurePlugin();
  const [saving, setSaving] = React.useState(false);
  // the choice, shown until stash's reloaded configuration has it
  const [pending, setPending] = React.useState<GazeSettings["source"] | undefined>(undefined);
  const [note, setNote] = React.useState<{ tone: "red" | "muted"; text: string } | undefined>(undefined);
  React.useEffect(() => setPending(undefined), [current]);
  const shown = pending ?? current;

  const choose = async (value: string) => {
    if (!isGazeSource(value) || value === shown) return;
    if (!configurePlugin) {
      setNote({
        tone: "muted",
        text: `This stash can't save it from here: set Settings → Plugins → Skilltree → Eye tracker to "${value}".`,
      });
      return;
    }
    setSaving(true);
    setPending(value);
    setNote(undefined);
    try {
      await savePluginSettings(createClient(), configurePlugin, (now) => withGazeSource(now, value));
    } catch (err) {
      setPending(undefined);
      setNote({ tone: "red", text: `Couldn't save: ${errorText(err)}` });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className={`stp-col stp-gap-sm${props.className ? ` ${props.className}` : ""}`}>
      <label className="stp-field stp-small">
        Gaze source
        <select value={shown} disabled={saving} onChange={(e) => void choose(e.currentTarget.value)}>
          {GAZE_SOURCE_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </label>
      {note && (
        <p className={`stp-small stp-lh stp-tone-${note.tone}`} role={note.tone === "red" ? "alert" : "status"}>
          {note.text}
        </p>
      )}
    </div>
  );
}
