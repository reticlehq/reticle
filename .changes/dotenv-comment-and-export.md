### Fixed

- **`@reticlehq/server` — `RETICLE_TELEMETRY=0 # off` in a `.env` file left telemetry on.** A comment after a value was read as part of the value, and a line that starts with `export` was not read. This applied to every variable in `.env`, including the license key. Lines with `export` now load into the environment of the CLI too. `reticle init --license` now also replaces a key written as `RETICLE_LICENSE_KEY = old`. Before, it added the new key below that line, and the old key stayed in use.
