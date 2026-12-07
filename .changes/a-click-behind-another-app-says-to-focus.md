### Fixed

- **`@reticlehq/computer` — a click on an app behind another app says to bring the app to the front.** An app that the computer realm opened can be behind the window of another app. A click there was refused with only the hint `allowOccluded`, which is wrong for a real window. The refusal now says to bring the app to the front with the action `focus` and args `{ foreground: true }`. Seen in a platform task: TextEdit opened behind Visual Studio Code, and the planner stopped.
