### Added

- **`@reticlehq/server` — `reticle computer` is the start of Reticle on a machine.** It starts the daemon if it is not running, then opens the control panel, which shows what an agent does in a desktop app, a browser or a terminal. `reticle computer --app Mail` joins an application, `--command '["npm","test"]'` joins a terminal, and `--list` lists the applications that can be joined. It is the first line of `reticle --help`.

### Fixed

- **`@reticlehq/server`, `@reticlehq/computer` — a page is no longer taken for a desktop app because its url starts with `app://`.** An Electron app can load its page from `app://`. Under a control panel that page kept its own HUD, and the agent got advice for a desktop app. A peer is now known by its hello, and a terminal session reports itself as a terminal, not as the computer.
- **`@reticlehq/server` — a terminal session is listed as a terminal.** `reticle_session`'s capabilities listed it as a desktop app, so a plan gave it desktop steps. `reticle_open_realm` now also says which realm to choose: the app's own browser session for the page you build, `computer` for another application, a system dialog or a file, and `terminal` for what a command-line program prints.
