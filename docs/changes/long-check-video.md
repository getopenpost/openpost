### Fixed

- **Repairs for damaged cuts:** agents get the last cut first, so all repairs from `speech.checkCuts` can be sent in one call. Before, each one moved the next.
- **First check after reopening:** the loudness of each recording is now kept in the browser, so reopening a project with an hour of footage no longer reads all of its sound again.
