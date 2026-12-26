### Fixed

- **`@reticlehq/browser` now explains that some browsers block `ws://` connections from HTTPS pages.** When a non-loopback page connects to localhost, Chrome may ask for Local Network Access. The warning shows how to request it with the lease `permissions` option. Closes [#1841](https://github.com/reticlehq/reticle/issues/1841).
