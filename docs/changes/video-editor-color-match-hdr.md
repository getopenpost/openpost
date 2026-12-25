### Added

- Match color on the Color page, Cameras panel and clip menu (plus `color.match` and `multicam.matchColors` for agents) matches exposure, white balance, contrast and saturation across clips or camera group angles in linear working space, grouping clips by source camera and writing editable Primaries controls in one undo step.
- Linear-space auto exposure and white balance (`color.auto`) shared between the Color page Auto balance tool, clip menu and agents.
- HDR clip detection in Media info (HLG, PQ and Dolby Vision Profile 8, marking Profile 5 unsupported) with a WebAssembly SIMD 3D-LUT HDR-to-SDR converter shared across thumbnails, filmstrips, paused preview, stills, proxies and rendered BT.709 exports, while keeping fast instant copy with intact colour tags for homogeneous HDR cuts.

### Fixed

- Mixed HDR+SDR and rendered HDR exports no longer copy raw HDR packets into SDR streams or render with mismatched curves between preview and export.
