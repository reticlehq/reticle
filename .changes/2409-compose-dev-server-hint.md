### Fixed

- **`@reticlehq/server` — the no-session hint now checks ports published by Docker Compose.** When a project had a `docker-compose.yml` or `compose.yaml` publishing a web port, the session list ignored it and suggested a local dev script on another port. It now scans those published ports, names the published URL, and suggests `docker compose up` first. Closes [#2409](https://github.com/reticlehq/reticle/issues/2409).
