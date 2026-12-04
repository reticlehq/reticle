### Fixed

- **`@reticlehq/browser`, `@reticlehq/server` — a leased tab reported `__reticle_session` in `status.route` and `reticle_navigate` URLs.** Leased pages carry `__reticle_session` on their URL so the SDK can correlate the session, and `pageRoute`, `navigateResult`, `historyResult`, and `navigateLease` echoed it back to the agent. Reticle's own query parameters are now stripped from the reported route and navigation URLs while staying on the real tab URL (`pageHref` and `gotoLease`). Closes [#2645](https://github.com/reticlehq/reticle/issues/2645).
