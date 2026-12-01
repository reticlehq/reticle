### Fixed

- **`@reticlehq/server` — `reticle_session { action: "yield" }` refused the summary that agents send with it.** Agents finished a turn with `{ action: "yield", summary, claim, mode: "done" }`, the arguments of `end`, which shares the tool. The call was refused, at the moment the agent handed the tab back, and some agents stopped there. A yield now takes `summary` and shows it on the panel, like `note`. A `mode` that is not `ask` reads as `waiting`. A `claim` is not graded: only `end` grades one. The answer's `note` says what the yield read differently.
