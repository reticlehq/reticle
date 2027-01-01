### Fixed

- **`reticle stop`, `reticle serve`, and `reticle kill` verify pidfile process identity before signalling or replacing a live PID.** Unrelated live processes are treated as stale and never signalled; when `ps` is unavailable or fails, the pidfile is left intact instead of being treated as stale. Closes [#2563](https://github.com/reticlehq/reticle/issues/2563).
