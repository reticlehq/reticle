### Fixed

- **`@reticlehq/server` — leased SSR pages no longer get a URL rewrite before hydration.** The lease init script called `history.replaceState` to stamp `__reticle_session` on the URL even after writing the lease id to `sessionStorage`, causing React hydration mismatches on SSR apps like TanStack Start. When `sessionStorage` holds or accepts the id, the init script now leaves the URL unchanged and falls back to `history.replaceState` only when storage fails. Closes [#2299](https://github.com/reticlehq/reticle/issues/2299).
