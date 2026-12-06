### Fixed

- **`@reticlehq/server` — the Harness opened the same page again and again.** On a long task, after a login that failed, the drive opened `/login` more than 20 times in a row, until its step budget ran out. Now the third navigation in a row to the same page, with nothing done on it between, is refused. The answer tells the drive to act on the page or to finish and say what stopped the journey. Reticle's own URL parameters do not make it a different page.
