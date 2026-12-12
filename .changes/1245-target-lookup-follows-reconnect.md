### Fixed

- **`@reticlehq/server` — an act right after `reticle_navigate` could fail with a bare "session disconnected".** The page lookup that turns `target` into a ref ran before the act and did not follow a reconnect the way the act itself does, so a second socket reconnect (seen on Next 16 with Turbopack) reached the agent as a transport error. `reticle_act` and `act_and_wait` now re-ask that lookup on the session that took over, and act there. Closes [#1245](https://github.com/reticlehq/reticle/issues/1245).
