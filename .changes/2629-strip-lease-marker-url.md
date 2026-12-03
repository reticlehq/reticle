### Fixed

- **`@reticlehq/browser`, `@reticlehq/server` — strip `__reticle_session` from the page URL after the SDK reads it.** When a leased tab redirected to a sign-in page, the app kept `__reticle_session` in its return URL and carried the marker back after sign-in. The SDK now saves the session id in `sessionStorage` and removes `__reticle_session` with `history.replaceState` before observers start, while the server and pool keep identifying the lease by `sessionStorage`, `lease-` id claims, and the redirect init script. Closes [#2629](https://github.com/reticlehq/reticle/issues/2629).
