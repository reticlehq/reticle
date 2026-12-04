### Fixed

- **`@reticlehq/server` — `reticle_flow_save { flowName: "last-journey" }` saved an older journey after a `reticle_act_and_wait`.** An agent proved its newest action with `reticle_act_and_wait`, then saved `last-journey`. The save kept an earlier `reticle_act { steps }` journey, which was not the action the agent had just proved. The save now refuses. The refusal names the `drive-…` flow that session end saves the `reticle_act_and_wait` as, and tells you how to save it under your own name. Closes [#2637](https://github.com/reticlehq/reticle/issues/2637).
