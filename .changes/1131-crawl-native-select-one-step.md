### Fixed

- **A crawl spent one step on every option of a native `<select>`, and reported the options as dead controls.** A script click on an option of a closed select does not select it, so a country field could use the whole step budget and fill the anomaly list. A single-choice `<select>` is now one control and one step. Options of a custom list are still clicked. Part of [#1131](https://github.com/reticlehq/reticle/issues/1131).
