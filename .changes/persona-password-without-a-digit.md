### Fixed

- **`@reticlehq/server` — a password with no digit in a task was not kept on the machine.** "Sign in as standard_user with password secret_sauce" left the password in the persona, because an unquoted value counted only with a digit in it. The platform then redacted it, and the Harness typed the redacted text, so every sign-in failed. An unquoted value with a digit, an underscore or one of `!@#$%^&*` now counts. It is kept as a secret on this machine and redacted from the text that is sent. A plain word after "password" is still prose.
