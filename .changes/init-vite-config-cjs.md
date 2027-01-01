### Fixed

- **`reticle init` hid a `vite.config.cjs` or `vite.config.cts` behind a new config.** It did not look for these two names, so it wrote a `vite.config.mjs` or `vite.config.ts` and reported the step as done. Vite loads the new file first, so the app lost its aliases, plugins and server settings, in `vite build` too. `init` now adds the plugin to the config that the app has, or gives a manual step when it cannot edit that config. If an earlier run wrote the second file, delete it and run `reticle init` again.
- **`reticle init` put the plugin in the list of another tool.** In a config with `module.exports`, or in a function with a spread, `init` could add `reticle()` to `css.postcss.plugins` and report the step as done. The app then failed to build. This is now a manual step.
