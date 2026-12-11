### Fixed

- **`compare { as: "number" }` read a number with a Unicode minus sign as positive.** `Intl.NumberFormat` writes U+2212 (`−`), not `-`, in the sv, nb, fi, hr, sl and eu locales, and typeset prices use it too. So a page that showed `−5` matched a server value of `5`, and the check passed when it had to fail. The sign now reads as negative, the same as `-5`. Follows up [#1309](https://github.com/reticlehq/reticle/issues/1309), which fixed the ASCII minus.
