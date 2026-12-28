### Fixed

- **`@reticlehq/browser` — a rendered step screenshot left out every iframe.** When the page draws its own screenshot, an iframe was missing from the picture and the content below it moved up, so the picture could not show anything inside a frame, and nothing said so. A same-origin frame is now drawn from its own document, with its secret fields masked. A visible frame that the page cannot read is drawn as a box that says "Frame not drawn", and the `limitations` of the screenshot name it (#1947).
