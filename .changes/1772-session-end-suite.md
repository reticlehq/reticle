### Fixed

- **A session could end "proved" after a flow suite or replay failed.** A failed replay was not recorded as a check of the session, and a parallel suite recorded on its own leased tabs. Now each flow suite, each full flow replay and each `verify change` that ran flows is one check of the tab that asked for it, with the verdict the call returned. A session end waits for a call that still runs, and names a suite that failed or was not decided. See [#1772](https://github.com/reticlehq/reticle/issues/1772).
