### Fixed

- **`@reticlehq/browser`, `@reticlehq/server` — strip lease markers from the page URL after reading them.** App sign-in redirects previously captured `__reticle_session` and `__reticle_project` in return URLs. The SDK now stores the session id and strips both params with `history.replaceState`. HTTP 302 redirects before `connect()` still carry the pool URL. Closes [#2629](https://github.com/reticlehq/reticle/issues/2629).
