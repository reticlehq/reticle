### Fixed

- **`@reticlehq/server` — a flow that broke after a code change could be excused as "flaky".** The flake ledger counted every suite run, so four passes on working code followed by one failure on changed code read as intermittent, and `reticle gate` quarantined the flow and passed. In a git checkout the count now starts again when the commit or the uncommitted changes differ, and when git cannot tell. A project outside git keeps the old count.
