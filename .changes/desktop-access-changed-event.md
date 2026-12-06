### Added

- **`@reticlehq/core`, `@reticlehq/server` — telemetry for app and command access in Reticle Desktop.** When a person allows or blocks an app or a command for agents in Settings, Permissions, Reticle Desktop now sends `desktop_access_changed` through the engine it bundles. It holds only the kind (`app` or `command`), allowed or blocked, and whether the program can run any code. It never holds the app's or the program's name. The same opt-outs apply.
