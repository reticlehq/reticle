### Fixed

- **An auto-saved flow's name kept the query and the percent escapes of its start page.** A check on `/login?next=%2F` was saved as `drive-a-textbox-appears-login-next-2f`, so a person could not tell what the flow did from its name. The name now uses the decoded path without its query or fragment: `drive-a-textbox-appears-login`. Flows saved before this keep their names. Closes [#2631](https://github.com/reticlehq/reticle/issues/2631).
