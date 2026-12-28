### Fixed

- **`@reticlehq/browser` — the human recorder saved flows that did not replay what the person did.** A click on the icon or text in a button now records the button. A replay now submits a form once. The recorder now keeps number, date, time, range and color values. A file choice and a choice of several options now record a step, and `@reticlehq/server` reports the flow as `not_replayable` with the reason.
