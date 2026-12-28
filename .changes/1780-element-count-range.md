### Added

- **An `element` check accepts a range of counts.** `count: { min: 2, max: 5 }` accepts 2 to 5 matches, and either end can be left out. Closes [#1780](https://github.com/reticlehq/reticle/issues/1780).

### Fixed

- **A `count` beside a virtualized list no longer answers `yes` or `no` from the rendered rows alone.** Rows that are not in the DOM can also match, so the verdict is `unknown` where they could change it. `count: 0` answered `yes` there, although `absent: true` answered `unknown`.
