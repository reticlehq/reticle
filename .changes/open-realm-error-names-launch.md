### Fixed

- **`@reticlehq/server` — `reticle_open_realm` no longer tells an agent to "add --open".** When the app was not running, the error named the command-line flag `--open`, and the `next` field said `launch: true`. The error now leaves the command-line hint out, so the two agree.
- **`@reticlehq/server` — a reused computer realm closed under the agent that reused it.** Agent A opened an app and left. Agent B opened the same app and got `reused: true`, and 30 s later the leave of agent A closed the session under agent B. A reused realm now belongs to the agent that asked for it.
