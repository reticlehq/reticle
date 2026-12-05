### Fixed

- **`@reticlehq/browser`, `@reticlehq/server` — capped page snapshots returned up to 50 unread references without counting unread elements.** A `reticle_look { action: "page", limit }` call stopped the tree at `limit`, yet `unread` still listed up to 50 sibling refs and omitted how many elements sat past the cut. Capped snapshots now return a small sample of unread references (`MAX_UNREAD_BRANCHES = 5`), report the total unread DOM elements in `unreadElements`, and keep `unreadOverflow` when more branches remain. Closes [#2648](https://github.com/reticlehq/reticle/issues/2648).
