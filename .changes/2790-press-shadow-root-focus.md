### Fixed

- **A press on a control in a shadow root did not use the real keyboard.** Reticle read focus from the document, which names only the shadow host, so the control looked unfocused. On a leased tab the press then stayed in the page with the reason `target-cannot-hold-focus`. Focus is now read from the control's own root, so the real key goes out, and `focused` is reported for these controls. Closes [#2790](https://github.com/reticlehq/reticle/issues/2790).
