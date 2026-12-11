### Fixed

- **`@reticlehq/server` — a replay refused one search input as ambiguous.** A role anchor with `alsoRoles` runs one query for each role. The SDK's `textbox` query also finds a search box, so an anchor that accepts `textbox` and `searchbox` found the one search input two times. The replay counted two controls and refused the step as ambiguous. A replay now counts each control once. Two different controls that the anchor's roles find are still ambiguous, and the replay does not pick one. Refs [#2058](https://github.com/reticlehq/reticle/issues/2058).
