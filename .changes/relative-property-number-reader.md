### Fixed

- **`@reticlehq/engine` — `increased` and `decreased` joined separate numbers and dropped a Unicode minus sign.** The reader removed every character that is not part of a number. "2 of 5" became 25, "11,87" became 1187, and "−5 kr" (U+2212, written in sv, nb, fi, hr, sl and eu) became 5. A check could pass or fail on a number that the page never showed. These properties now read numbers like the `compare` predicate. A reading with no number or with several numbers is unknown, and the reason quotes the reading.
