### Fixed

- **A zero-install lease no longer tells the agent to edit a site it does not own.** Every verdict named `registerStore` as the fix for a store it could not read. The agent cannot change that site. The gap now stands without that remedy, and coverage stays partial. Closes [#2647](https://github.com/reticlehq/reticle/issues/2647).
