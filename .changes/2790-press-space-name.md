### Fixed

- **`press` with `key: "Space"` did not activate a button in the page.** The key event carried `key: "Space"` and no `code`, so no Space handler matched it. `Space` is now the space bar: `key` is `" "` and `code` is `"Space"`. Refs [#2790](https://github.com/reticlehq/reticle/issues/2790).
