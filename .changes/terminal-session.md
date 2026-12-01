### Added

- **`@reticlehq/computer`: a command-line program joins the bridge as a session.** Run `reticle-computer --command '["npm","run","migrate"]'`. The session shows the command's status, a stdin box, and the lines it printed on stdout and stderr. `reticle_look`, `reticle_assert`, `reticle_act_and_wait` and flows work on it as they work on a desktop application. Type or fill on `stdin`, press Enter to send the line, and press Control+C to interrupt. The session stays after the program exits, so the agent can read how it ended. Each list shows the newest 200 lines and says how many it left out.

### Fixed

- **`@reticlehq/computer`: a refused action says the driver's reason.** The general refusal named only a code. It now gives the reason the driver sent.
