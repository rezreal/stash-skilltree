# Vendored: tobiifree SDK

TypeScript SDK (with its WebAssembly protocol core embedded) from
https://github.com/Aetherall/tobiifree, commit `ad82906`, GPL-3.0 (see
LICENSE; compatible with this project's AGPL-3.0).

Changes for skilltree, all marked `skilltree:`:

- `sdk/src/webusb.ts`: accept the Tobii 4C (`2104:0127`) and IS5
  (`2104:031e`) besides the ET5. They use the same protocol (upstream PRs
  #12 and #13).
- `sdk/src/tobii.ts`: browser-only device picking; reuses an already
  permitted device before prompting.
- `sdk/src/core.ts`, `sdk/src/protocol.ts`: frames carry the status word of
  their header (`TtpFrame.status`; 0 = accepted, upstream PR #14). This wasm
  build has no `response_status()`, so it is read from the wasm memory in
  front of the payload. `writeScratch` refuses a blob larger than its buffer.
- `sdk/src/usb_source.ts`: requests answered with a non-zero status fail with
  `TtpStatusError`, including the calibration upload. Setting the display area
  waits for the ack before reading it back (a get right behind a set returns
  the old area) and no longer swallows errors. A rejected calibration start is
  retried after stopping an open session. New `cancelCalibration()`.
- `sdk/src/source.ts`: optional `onFrame`, `cancelCalibration` and `calRetrieve`.
- Removed the Node-only `nodeusb.ts` and `gusb.ts`.

Update by copying `sdk/src` from a newer upstream commit and reapplying
these changes.
