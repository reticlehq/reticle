### Fixed

- **`@reticlehq/browser` — a `sendBeacon` call showed twice in the network channel.** The patched `sendBeacon` reported the beacon, and then the browser's resource timing entry for it reported it again. Two records of one write can read as a double submit. A patched beacon now has one record. Refs [#2287](https://github.com/reticlehq/reticle/issues/2287).
