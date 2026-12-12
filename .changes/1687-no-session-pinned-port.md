### Fixed

- **`@reticlehq/server` — the no-session answer could open another project's app when this project's dev script pins a port.** With a `dev` script of `next dev -p 3001` and nothing listening on :3001, a lone unrelated server on :8080 became the command: `reticle open localhost:8080`. The answer now says that the pinned port is not listening, so the dev server is not running, and it hands back no command and no port. When the pinned port does listen, the answer uses it, even when other ports also answer. Closes [#1687](https://github.com/reticlehq/reticle/issues/1687).
