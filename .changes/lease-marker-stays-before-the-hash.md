### Fixed

- **`@reticlehq/server` — a navigation to a relative URL put Reticle's session marker inside the hash.** A drive on a hash-routed app navigated to `#/active`, and the tab opened `#/active?__reticle_session=…`. A hash router read the marker as part of the route and showed nothing. Now the marker goes before the `#`. A relative URL that already carries the marker does not get a second one.
