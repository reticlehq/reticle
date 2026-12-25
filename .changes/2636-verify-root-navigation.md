### Fixed

- **`reticle verify <origin>/` now navigates when the live tab is on another path of that origin.** A hidden tab record still sitting on the root URL counted as "already there", so the navigation was skipped and the verdict graded the other page. The already-at check now reads only the tabs `reticle open` could hand over. Closes [#2636](https://github.com/reticlehq/reticle/issues/2636).
