### Fixed

- **`@reticlehq/server` — `reticle_session { action: "list" }` and project memory suggested `init` when a terminal session from another git worktree was open.** Peer sessions (terminals and desktop apps) now report their working directory for worktree scoping, never beat an in-app web session on id-less resolution, and never trigger web-app `init` advice from unmatched evidence buckets. Closes [#2641](https://github.com/reticlehq/reticle/issues/2641).
