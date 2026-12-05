### Added

- **`@reticlehq/computer` and `@reticlehq/server` — pin a computer session to the task's window.** `reticle_open_realm { realm: "computer", app, window: { url, title } }` finds the window whose page has the origin and the path prefix of `url`, or whose title is `title` or starts with it. When no window matches within 10 seconds, the open fails. It never takes the front window in its place. The session then reads only that window. Before each action the realm checks that the window is still open and that its page is on an origin of the task: the origin of the pin, or an origin that the window showed just after a click of the task in its page. A key or a real click also needs the window to have the keyboard, and the window is raised first when the action asked for the foreground. A refusal says why, and sends nothing. A page that the task did not open (a tab of the person) is not read.

### Fixed

- **`@reticlehq/computer` — the overlay of Reticle Desktop was named as a cover.** A click on a link of a pinned tab was refused as covered by "a AXWebArea of Reticle". The overlay (`sh.reticle.desktop`, "Reticle overlay") is a surface of Reticle, as the HUD is, and it is no longer a cover. The main window of Reticle Desktop is still a cover.
