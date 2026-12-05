### Added

- **`@reticlehq/server` — Reticle Desktop sends its own usage events through its engine.** Two new events, `desktop_opened` and `desktop_task_ended`, say whether the desktop app is used and how its tasks end for the person. The app POSTs them to the engine it bundles (`/desktop/event`, loopback and JSON only). The engine checks each body against a strict schema of enums and sends it like every other event, so `RETICLE_TELEMETRY=0` and `DO_NOT_TRACK` apply. Neither event carries the task's words or a page address. See `docs/telemetry.md`.
