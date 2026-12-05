### Added

- **`@reticlehq/server` — a click that opens a file picker on a lease says so, and `upload` fills the picker.** Before, the click answered as if nothing happened: headless Chromium drops a picker that nobody listens to, and the agent had no way to give it a file. Now the act's answer has `left: { kind: "file-chooser", multiple, next }`, and the next `upload` fills the open picker with the same path rules as any upload. This is the first part of the computer frame for 4.1.
- **`@reticlehq/server` — a click on a lease that starts a download or opens a new window says so.** A download is saved into the project's `.reticle/downloads/` (git-ignored), and the answer gives its path: before, the file stayed in a browser temp folder that closed with the lease. A new window is reported with its URL and whether it is the same site. Reticle does not read a window of another site, as it reads no identity provider's page. A window that the browser reports after the click's answer (a sign-in page of another site loads first) is reported on the next action as `openedEarlier`.
- **`@reticlehq/server` — a click on a link waits for a slow download or a new window.** On a real site the browser reports either one only after a round trip to the server, and the click answered first. A click on a link that can open something (`href` to another page, `target`, or `download`) now waits up to 1.5 s, and stops as soon as the page goes to another address. A link that only runs code (`href="#"`) does not wait longer.
- **`@reticlehq/server` — a key press or a hover on a lease reports what opened.** These go through the page's real keyboard and pointer, and returned before anything was reported: Enter on a download link said nothing. What an earlier action opened now says "An earlier action", not "The action".

### Fixed

- **`@reticlehq/server` — a sequence step that the page refused for its arguments is not a failure of the app.** `upload` with `args: { files: [...] }` was refused before it was sent, and the plan was graded `verified: "no"`. It is now undecided, and the refusal names `args: { path }`.
- **`@reticlehq/server` — a desktop app is not told to replay a web page's saved flows.**

### Changed

- **`@reticlehq/server` — Reticle asks you on the screen before an agent opens an application you did not list.** Before, the agent was told to have you edit `~/.reticle/computer-open.json` by hand. Now the control panel, and every page with Reticle, shows "An agent wants to open <app> to finish its task. Allow it?" with **Allow once**, **Always** and **No**. The agent's call waits for the answer. **Always** adds the application to the list for you. The answer goes to Reticle, never to the agent's inbox. With nothing on the screen to ask on, the refusal is as before.
- **`@reticlehq/computer` — Stop asks again next time.** Stop in the HUD ends the task, and the next open of that application asks you again, also when it is on your list. Your list is not changed.
