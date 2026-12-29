### Fixed

- **`@reticlehq/server` — non-string fields in `target` (such as a serialized regex `{}`) were ignored and matched every element of the role.** `reticle_act`, `reticle_act_and_wait`, and `reticle_act { steps }` now refuse any non-string query field on `target` at the boundary with the field named (for example `` `target.name` must be a string ``), before querying or acting on the page. Closes [#1777](https://github.com/reticlehq/reticle/issues/1777).
