### Fixed

- **`press` with one key in `keys` did not do what the key does.** `{ keys: ["Enter"] }` and `{ keys: ["Space"] }` were accepted, but a button was not activated, and `{ keys: ["Tab"] }` did not move focus. They now do the same as `{ key: "Enter" }`. The destructive-action guard now also reads `keys`. Closes [#2812](https://github.com/reticlehq/reticle/issues/2812).
