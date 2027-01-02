### Fixed

- **`@reticlehq/browser` — `drag` did nothing on a control that captures the pointer.** A slider or card that calls `setPointerCapture` on pointerdown never got the moves, because they went to the drop target, and `hasPointerCapture` was always false for a driven pointer. A captured drag now goes to the capturing element, with `gotpointercapture` and `lostpointercapture`, as it does for a real mouse. A drag that nothing captures is unchanged. Closes [#1778](https://github.com/reticlehq/reticle/issues/1778).
