### Fixed

- **`@reticlehq/engine` — a click that opened a dialog, with nothing declared, did not say that Reticle answered it "no".** A long task clicked a button that asks `confirm()`. Reticle declined it so the tab cannot wedge, and the page said "You clicked: Cancel". The result read `nothing_declared` and did not mention the dialog, so the Harness did not retry with the yes the task asked for. Now such a click reads `dialog_declined`, with the question quoted. A pass of a declared consequence is still a pass.
