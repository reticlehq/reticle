### Fixed

- **`@reticlehq/server` — nothing said that an app still dials 4400 when the daemon runs on another port.** When the daemon runs on another port and the project's `.reticle.json` names no port, the no-session answer now says that the app dials 4400, and gives the two ways to fix it.
