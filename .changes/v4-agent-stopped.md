### Changed

- **`@reticlehq/server`: the run stays open when the coding agent disconnects.** Reticle used to end every session 10 seconds after the last agent's connection dropped. Now the session stays open, so the person keeps the run and the agent can continue when it comes back. A session that stays quiet still ends after its idle window.

### Added

- **`@reticlehq/browser`: the pointer tip says when the agent stopped answering.** When no coding agent has been connected for 30 seconds during a run, the tip says "✗ Agent stopped answering · 30 s". It goes back to "Agent working" when an agent connects again. A run with no agent at all, such as `reticle verify` or the Harness, never shows it. The HUD's agent row says "No coding agent connected · a note waits until one connects".
