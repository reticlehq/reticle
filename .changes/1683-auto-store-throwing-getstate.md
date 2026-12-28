### Fixed

- **`@reticlehq/react` — an auto-detected store whose `getState` throws is no longer registered.** A context provider of another library can look like a Redux store. Each state read then showed a `redux` entry with an `__error`, which looked like an app failure. Discovery now calls `getState` once before it registers a store, and skips a store that throws. Closes [#1683](https://github.com/reticlehq/reticle/issues/1683).
