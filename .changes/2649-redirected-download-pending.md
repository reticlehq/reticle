### Fixed

- **`@reticlehq/server`: a download behind a redirect counted as a pending navigation forever.** On a leased tab, a click on a link such as `/export` that redirects to a signed file URL left `session.pendingNavigationMs` growing after the file had downloaded, so an agent read a healthy tab as a hung app. The browser reports the download at the last URL, and the click was recorded at the first one. The daemon now follows the redirects back to the URL the page asked for. Follow-up to [#2649](https://github.com/reticlehq/reticle/issues/2649).
