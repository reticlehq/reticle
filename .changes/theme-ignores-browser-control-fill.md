### Fixed

- **`@reticlehq/browser` — a button the app never styled no longer reads off-theme.** The theme check compared an element's background with the design tokens, and an unstyled `<button>` or `<input>` wears the browser's own fill (ButtonFace, Field), which no token names. So every default button read `offTheme: true` in a real browser. A background equal to the browser's control fill is now not a theme violation. A background the app set outside its palette still is, and text colors are unchanged.
