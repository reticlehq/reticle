### Security

- **`@reticlehq/server` — a legacy credential slot was sent to the host that a repo's `cloud.json` names.** A slot written by an old CLI (`<projectId>` as a plain key, or `{ key }` with no `url`) has no cloud of its own. The sync daemon and `reticle connect` used it for any URL in `.reticle/cloud.json`, so a cloned repo could point your key at its own host. A slot with no cloud is now used only for the hosted cloud (`https://app.reticle.sh`). A self-hosted project with an old slot runs `reticle connect` once. Closes [#2512](https://github.com/reticlehq/reticle/issues/2512).
