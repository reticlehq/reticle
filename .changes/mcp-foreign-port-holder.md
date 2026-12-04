### Fixed

- **`@reticlehq/server` — a program on port 4400 stopped Reticle's MCP server for good.** When the daemon stopped as idle and another program took its port, each wake chose the same port, could not start a daemon there, and refused. The agent lost every Reticle tool until a person freed the port. The MCP server now moves to a free port when a program that is not Reticle holds the port. An app that dials the old port does not connect until the port is free or the app's port changes, and `reticle_session { action: "list" }` says so.
