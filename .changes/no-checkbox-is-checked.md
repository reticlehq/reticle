### Fixed

- **`@reticlehq/server` — "no checkbox is checked" could not be proved, and a checked state was read from the wrong bracket.** A task that ends "check that no checkbox is checked" gave no goal, so no drive of it could pass. Now "no" and "none of the" count as zero in that state, checked with an element count of 0. The check of what the page showed before the drive also read only the first `[…]` of a line, so `[value="on"] [checked]` read as not checked. It now reads every bracket, and a count of zero is never taken as already shown.
