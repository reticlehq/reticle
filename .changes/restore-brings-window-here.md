### Fixed

- **`window` with `restore` brings back a window from another Space.** On macOS, an app whose window was on another Space or in another Stage Manager set read as an empty tree, and `restore` answered "no such window". Now `restore` brings the app's window here, as a click on its Dock tile does, and the look tells the agent to use it. Like a click, it first waits until the person stops typing and moving the pointer. The app stays in front afterwards.
