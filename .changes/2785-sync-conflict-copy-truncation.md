### Fixed

- **`@reticlehq/server` — cloud sync conflict copies could exceed the 64-character flow name segment limit.** `keepConflictCopy` now truncates the last segment before appending `-conflict-<n>` so saved conflict copies remain valid flow names.
