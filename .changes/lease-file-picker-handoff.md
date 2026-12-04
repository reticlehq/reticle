### Added

- **`@reticlehq/server` — a click that opens a file picker on a lease says so, and `upload` fills the picker.** Before, the click answered as if nothing happened: headless Chromium drops a picker that nobody listens to, and the agent had no way to give it a file. Now the act's answer has `left: { kind: "file-chooser", multiple, next }`, and the next `upload` fills the open picker with the same path rules as any upload. This is the first part of the computer frame for 4.1.
