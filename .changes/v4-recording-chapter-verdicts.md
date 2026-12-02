### Added

- **`@reticlehq/core` / `@reticlehq/server` — a recording's chapters carry their verdicts.** A step that was a check (`reticle_act_and_wait`, `reticle_assert`) now has `verified`, the `claim` it checked, and the `source` it pointed at, in the manifest. A proof viewer can jump to the step that proved or broke something.
