### Fixed

- **`@reticlehq/server` — a cancelled navigation kept `pendingNavigationMs` growing forever.** A click on a link the browser cancels (or opens elsewhere) records a navigation `NET_PENDING`, but the page stays, so no `NET_REQUEST` ever closes it and every `reticle_session` read reported an ever-older pending navigation. Session health now counts that pending only while the same document has sent no later event; an in-flight fetch, and a navigation followed only by traffic from another document, still count. Closes [#2628](https://github.com/reticlehq/reticle/issues/2628).
