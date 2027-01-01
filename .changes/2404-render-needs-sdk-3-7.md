### Fixed

- **`@reticlehq/server`: a step screenshot asked a page SDK older than 3.7 to draw itself.** A page that declared no commands was always sent `render`, whatever version it reported. Reticle now checks that version first, sends nothing to an SDK older than 3.7, and says that the screenshot needs a newer SDK. See [#2404](https://github.com/reticlehq/reticle/issues/2404).
