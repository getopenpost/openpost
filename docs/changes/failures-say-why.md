### Changed

- When Instagram refuses a picture for its shape, the failed post now says which picture is too wide or too tall and the shapes Instagram takes. When a network gives no clear reason, OpenPost says so and points at the likeliest cause it can see.
- A failed automation run starts with what to do next. If it was given broken or cut-off JSON, you can correct the text there and run it again. Step data waits under Details.

### Fixed

- Deleting a scheduled post asks about the scheduled post and names the day it will not go out, instead of calling it a draft. Holding Shift no longer skips that question.
- Instagram's daily post limit and other reasons it names only in its error subcode are now recognised.
