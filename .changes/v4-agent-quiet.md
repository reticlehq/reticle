### Changed

- **`@reticlehq/browser`: while the agent thinks, the pointer tip says for how long.** After 4 seconds with no step the tip says "Agent working". From one minute it adds the time since the last step, for example "Agent working · 1m 20s". After 90 seconds of quiet the tip leaves. A long think is not shown as a lost agent.

### Fixed

- **`@reticlehq/browser`: the agent's pointer stays on screen while its tip shows.** The pointer hid 700 ms after each step, so "Agent working" was never visible. Now the pointer stays until the tip leaves.
- **`@reticlehq/browser`: the pointer tip leaves when a run ends after a long quiet.** It stayed after the automatic end.
