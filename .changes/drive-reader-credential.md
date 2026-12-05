### Security

- **`@reticlehq/server` — a `--drive` tab gave the machine's pairing token to a page on another origin.** When the driven page had no Reticle SDK, Reticle gave it a reader that carried the pairing token. The tab runs that reader in every later page, so a third-party site that the tab went to could read the token. The token admits a connection to the whole daemon. Now the reader of a driven tab carries a credential for its own session only. The bridge admits it only under that session id, and the credential stops when the drive ends.
