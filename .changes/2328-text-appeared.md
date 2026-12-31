### Fixed

- **`@reticlehq/engine` — a text check can pass on a toast that showed and hid inside the window.** The default `{ kind: "text", contains }` check reads the page as it is now, so a toast that mounted and unmounted while a request was pending came back absent even though `effect.appeared` listed the text. `{ kind: "text", contains, appeared: true }` holds when that text showed at any time in the window. Closes [#2328](https://github.com/reticlehq/reticle/issues/2328).
