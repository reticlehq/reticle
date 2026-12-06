### Fixed

- **`@reticlehq/server` — the Harness said "not found" when the site had blocked it.** Wikipedia served the engine's browser a bot check ("We suspect this request is automated"). The Harness drove 45 actions on that page and then reported the task's text as "not found on the pages it reached", for words the article has. Now the Harness reads the page before it drives. If the page is a bot check, a CAPTCHA or a browser check, it stops at once and says so: "The site refused Reticle's automated browser". It spends no steps.
