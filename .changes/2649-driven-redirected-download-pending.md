### Fixed

- **`@reticlehq/server`: a download behind a redirect counted as a pending navigation on a driven page.** With `--drive`, a click on a link such as `/export` that redirects to a signed file URL left `session.pendingNavigationMs` growing after the file had downloaded. The daemon now follows the redirects back to the URL the page asked for. Follow-up to [#2649](https://github.com/reticlehq/reticle/issues/2649).
