### Fixed

- **`@reticlehq/browser` — `drag` can move by a pixel offset, and refuses an argument it does not read.** A swipe or a slider moves by a distance, not onto another element, and `drag` only took a drop target: `{ deltaX: -120 }` was dropped, the pointer went nowhere, and the call reported success. `args.by: { x, y }` now drags that distance from the source point, and a burst's `settleMs: 0` is accepted. An unknown drag argument is refused before any pointer event, as is naming both a drop target and an offset. Closes [#1837](https://github.com/reticlehq/reticle/issues/1837).
