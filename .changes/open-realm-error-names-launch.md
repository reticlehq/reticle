### Fixed

- **`@reticlehq/server` — `reticle_open_realm` no longer tells an agent to "add --open".** When the app was not running, the error named the command-line flag `--open`, and the `next` field said `launch: true`. The error now leaves the command-line hint out, so the two agree.
