### Fixed

- **`@reticlehq/server` — "open the author page of "Albert Einstein"" made the name a goal.** A Harness task said to open the author page of "Albert Einstein" and check that the page says "Born: March 14, 1879". The name was on the start page, so the Harness graded it "already true", and the run could not be proved. A quote after "open the … page of", "go to the … page of" or "visit the … page of" now names a thing to open, not a goal, when another quote names the end.
