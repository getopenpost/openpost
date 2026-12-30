### Fixed

- **Repairs for damaged cuts:** agents get the last cut first, so all repairs from `speech.checkCuts` can be sent in one call. Before, each one moved the next.
