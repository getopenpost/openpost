### Added

- Match color on the Color page and clip menu (plus `color.match` for agents) matches exposure, white balance, contrast and saturation from one or many clips to a reference clip or frame in linear working space, grouping clips by source camera and writing editable Primaries controls in one undo step.
- Linear-space auto exposure and white balance (`color.auto`) shared between the Color page Auto balance tool, clip menu and agents.
- HDR clip detection in Media info (HLG, PQ and Dolby Vision) with one shared HDR-to-SDR tone-mapping curve across thumbnails, filmstrips, preview, stills, proxies and rendered BT.709 exports.

### Fixed

- Phone HDR (HLG and PQ) footage is no longer copied raw into SDR exports or rendered with mismatched browser tone curves between preview and export.
