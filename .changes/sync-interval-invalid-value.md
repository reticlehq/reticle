### Fixed

- **`reticle sync --watch` synced in a hot loop when `RETICLE_SYNC_INTERVAL_MS` was not a number of milliseconds.** A value such as `30s`, an empty string, `0`, a negative number or one above 2147483647 made the timer fall back to 1 ms, so the watch loop called the cloud about a thousand times a second and printed `syncing every NaNs`. Such a value now gives the 60-second default, the same way `RETICLE_HEARTBEAT_MS` is read.
