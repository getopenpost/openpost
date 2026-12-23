### Changed

- The Video Editor exports faster on computers with several processor cores. Up to four workers draw and encode parts of the video at the same time, and the editor stays usable while they do.

### Fixed

- Exports without sound, and image sequences, use the same fonts as the preview. They could fall back to a system font for titles and captions.
- Titles inside a nested sequence wait for their font before the first exported frame.
