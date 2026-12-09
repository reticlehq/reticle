### Fixed

- **`@reticlehq/server`: `reticle verify` no longer syncs other linked projects.** A one-shot `verify` synced every linked checkout when it ended, and wrote `-conflict-` copies of their flows. Now it syncs only the project it was started in. Closes [#2504](https://github.com/reticlehq/reticle/issues/2504).
