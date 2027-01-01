### Fixed

- **Lease navigation errors no longer ask for a defect report.** Errors that ask whether the app is running map to `NO_SESSION`, while certificate (`ignoreHTTPSErrors`) and timeout (`NAV_COMPILING_ADVICE`) errors keep their own recovery guidance without adding a defect-report prompt. Closes [#1678](https://github.com/reticlehq/reticle/issues/1678).
