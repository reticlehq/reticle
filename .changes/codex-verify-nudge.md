### Added

- **`@reticlehq/server` — Codex is asked to verify a UI change before it reports done.** The Codex Stop hook that `reticle init` writes now reads the session's rollout. When the last change to a UI source file (`.tsx`, `.vue`, `.css` and others) has no Reticle verdict after it, Codex is asked one time in the session to prove the change in the running app. A comment-only change does not count. `RETICLE_VERIFY_NUDGE=0` turns it off. Claude Code gets the same ask from the Reticle plugin.
