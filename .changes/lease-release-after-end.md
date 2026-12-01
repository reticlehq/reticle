### Fixed

- **`@reticlehq/server` — a lease release with no `sessionId` was refused after `session end`.** `reticle_session { action: "end" }` releases the lease of the session it ends. An agent that then sent `reticle_lease { action: "release" }` got the refusal "needs a sessionId: this agent holds no lease". The release now answers `released: false` with a `note` that says why. A release with no id still refuses when the agent holds more than one lease.
