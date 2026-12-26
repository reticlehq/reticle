### Added

- **`@reticlehq/server` — Lease renewal and configurable per-lease lifetime.** Long journeys such as sign-in with a one-time code could outlast the fixed 5-minute lease TTL and lose the tab mid-flow. `reticle_lease { action: "acquire" }` now accepts `ttl_ms` (capped at 30 minutes), and `reticle_lease { action: "renew" }` resets a held lease's expiry clock and optionally updates its lifetime within the cap. Closes [#2316](https://github.com/reticlehq/reticle/issues/2316).
