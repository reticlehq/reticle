### Fixed

- **The computer realm works in Claude Cowork.** Claude starts the MCP server with `node`, so macOS asks Accessibility and Screen Recording permission for `node`, not for a terminal. The error said "Allow the terminal", and a person in Cowork had no terminal to allow. Now the error names the program that macOS asks for, and macOS shows its own prompt once, which adds that program to the list.
- **`reticle-computer` in the Cowork shell says what to do.** Cowork runs shell commands in a Linux virtual machine, where no Mac application and no daemon can be reached. The command now stops there and tells the agent to open the application with `reticle_open_realm`.
- **A refused window action is a refusal.** The Mac helper refused an unknown window arrangement, or an element in no window, with a reason that the realm did not know. The agent then got a raw schema error. Now it gets the refusal and its reason.
