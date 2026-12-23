### Changed

- The Video Editor mixes and encodes the sound of an export in the background, several times faster than before. The editor stays responsive while it does.
- Exporting sound as AAC is much faster in browsers without a built-in AAC encoder. Parts of AAC clips that nothing changes, such as the video sound between timer beeps, are copied as they are and lose no quality.

### Fixed

- Exports no longer drop a few hundredths of a second of sound every five seconds when a clip plays an MP3 or another compressed file, and compressed clips no longer start with a short dropout.
