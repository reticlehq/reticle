### Fixed

- **`@reticlehq/browser` — the human recorder saved flows that did not replay what the person did.** A click on the icon or text in a button now records the button. A click or Enter that submits a form no longer records a second submit, but a handler that submits after an `await` can still record one. The recorder now keeps number, date, time, range and color values. A file choice and a choice of several options now record a step, and `@reticlehq/server` reports the flow as `not_replayable` with the reason.
