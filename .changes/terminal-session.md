### Added

- **`@reticlehq/computer`: a command-line program joins the bridge as a session.** Run `reticle-computer --command '["npm","run","migrate"]'`. The session shows the command's status, a stdin box, and the lines it printed on stdout and stderr. `reticle_look`, `reticle_assert`, `reticle_act_and_wait` and flows work on it as they work on a desktop application. Type or fill on `stdin`, press Enter to send the line, and press Control+C to interrupt. The session stays after the program exits, so the agent can read how it ended. Each list shows the newest 200 lines and says how many it left out.
- **`@reticlehq/server`: `reticle_open_realm { realm: "terminal", command: [...] }` opens a command-line program as a session.** It runs only a program that the person listed in `~/.reticle/computer-open.json` as `"commands": ["npm"]`. The first word of the command must match a listed name exactly. `reticle_close_realm` stops it.

### Fixed

- **`@reticlehq/computer`: a refused action says the driver's reason.** The general refusal named only a code. It now gives the reason the driver sent.
- **`@reticlehq/server`: a realm opened by `reticle_open_realm` joins the daemon that opened it.** It dialled the default port before, so a daemon on another port opened a realm that joined a different daemon.
