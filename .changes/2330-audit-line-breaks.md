### Fixed

- **The page audit now reports bad line breaks and rows under a sticky bar.** It already found clipped text, overlap and contrast. It missed a heading whose last line is one word, a date or id split over two lines, and a row hidden under a sticky app bar. `reticle_look { action: "page", audit: true }` now returns those findings. Closes [#2330](https://github.com/reticlehq/reticle/issues/2330).
