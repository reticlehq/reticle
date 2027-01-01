### Fixed

- **`@reticlehq/server` — `reticle open` now rejects unknown flags.** Before this fix, `reticle open` ignored every flag other than `--port` and `--navigate` and reported success. Now it returns an error that names the flag. For `--storage-state`, it points to `verify --storage-state` or `reticle_lease` with `seedStorage`. For `--headed` and `--timeout`, it points to `verify`. Closes [#1684](https://github.com/reticlehq/reticle/issues/1684).
