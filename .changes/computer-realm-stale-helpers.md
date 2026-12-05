### Fixed

- **`@reticlehq/computer` — after a daemon restart, two helpers fought over one application.** The helper of the old daemon joined the new one under the same session id as the new helper. Each replaced the other about twice a second, and every action on the application lost its session. A helper that a newer one replaces now stops. A helper also stops when its application quits, so it no longer joins the next daemon.
- **`@reticlehq/server` — `reticle_open_realm` reused the session of an application that had quit and started again.** Every action on it then failed. It now closes that session and opens a new one.
- **`@reticlehq/computer` — a press of `" "` was "unknown-key".** The realm now sends the space bar, as the page realm does.
