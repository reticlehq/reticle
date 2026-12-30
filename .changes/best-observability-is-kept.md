### Fixed

- **`@reticlehq/server` — a drop in observability was never reported.** `reticle_verify { action: "coverage" }` compares a run with the best observability of the project and reports a drop as `observabilityRegressed`. Every write of `.reticle/project.json` left that best out, so there was never a best to compare with. The file now keeps it. A run that drove fewer than three controls is too small to compare, so it does not set the best.
