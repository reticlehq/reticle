### Added

- **`@reticlehq/browser`: the pointer tip says when no step came from the agent for 30 seconds.** The line reads "No step from the agent for 30 s" and stays until the next step or the end of the run. Reticle sees steps, not thought, so it does not say the agent stopped. While this line shows, the takeover card does not say that the agent drives.

### Fixed

- **`@reticlehq/browser`: the agent's pointer stays on screen while its tip shows.** The pointer hid 700 ms after each step, so "Agent working" was never visible. Now the pointer stays until the tip leaves.
- **`@reticlehq/browser`: the pointer tip leaves when a run ends after a long quiet.** It stayed after the automatic end.
