### Fixed

- **`@reticlehq/server` — a step screenshot in `reticle_act { steps }` could show the page after the next step.** From the second capture on a tab, the step answered while the picture was still being taken, so the next step could change the page first. An agent could then report a defect that was not there. A step followed by another step now waits until its picture is taken. It does not wait for the file, and a `burst` is not held back. Closes [#2479](https://github.com/reticlehq/reticle/issues/2479).
