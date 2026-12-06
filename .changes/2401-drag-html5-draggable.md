### Fixed

- **`@reticlehq/browser` — dragging a row by a ref that named a wrapper or a child of the draggable element did not start the app's HTML5 drag.** `dragstart` was sent to the named element, so the draggable element's listener never ran. It is now sent to the `draggable="true"` element under the point where the drag starts, as a browser does. Part of [#2401](https://github.com/reticlehq/reticle/issues/2401).
