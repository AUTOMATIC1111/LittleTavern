This file lists breaking extension API changes only. Additive changes and new hooks or manifest fields are not recorded here.

### v459

- Changed the character editor form API used by `character.greetings` anchors and character edit tabs. `form` and `original` no longer expose `first_mes` or `alternate_greetings`; greetings now use one `greetings` array of `{ text, images }` entries.
