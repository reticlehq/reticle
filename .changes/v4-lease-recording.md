### Added

- **`@reticlehq/server` — record a leased tab.** `reticle_lease { action: "acquire", record: true }` records the tab until release. Frames go to `.reticle/recordings/` as JPEG files, with a `manifest.json`. Before each frame, the page blurs typed passwords and the private data it shows. A page that does not confirm its blur is not recorded. After a reload, frames wait until the new page confirms its blur again. Release answers `recording: { dir, frames, dropped, redacted }`, and `dropped` counts every frame that was left out, with the reason.
