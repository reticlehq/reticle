### Added

- **`@reticlehq/server` — `reticle_session { action: "end" }` reports a recording too.** Ending the session of a recorded lease stops the recording, as a release does. The answer now says `recording: { dir, frames, chapters, dropped, redacted }`, so the agent can tell you where the proof is. Before, only a release said it.
- **Telemetry: `recording_completed`.** One event for each recording, with counts only: frames kept, frames left out and why, what the page blurred, and the steps marked. It never sends the folder, a frame, a URL or a selector. See `docs/telemetry.md`.
