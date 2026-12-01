### Added

- **`@reticlehq/browser`: a page blurs its private data while a run is recorded.** The new `screen_redact` command blurs, in the page itself, every field that holds a secret, every text that shows an email, a payment card, a phone number or an IBAN, and every element that matches a CSS selector you give. A frame taken during the run never holds those values. The answer counts what each layer blurred, and content that appears later is blurred too. This is the first part of recorded proof.
