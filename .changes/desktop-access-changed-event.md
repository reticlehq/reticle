### Added

- **`@reticlehq/core`, `@reticlehq/server` — telemetry for app and command access in Reticle Desktop.** When a person allows or blocks an app or a command for agents in Settings, Permissions, Reticle Desktop now sends `desktop_access_changed` through the engine it bundles. It holds only the kind (`app` or `command`), allowed or blocked, and whether the program can run any code. It never holds the app's or the program's name. The same opt-outs apply.
- **`@reticlehq/core`, `@reticlehq/server` — telemetry for Reticle Desktop's first use.** Reticle Desktop now sends `desktop_tour_step` (each step of the first-use tour shown, skipped or finished) and `desktop_signin_changed` (each sign-in state) through the engine it bundles. Enums only. They show where a new person stops.
