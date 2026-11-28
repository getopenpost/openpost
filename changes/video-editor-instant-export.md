### Changed

- Video Editor exports of untouched cuts, including several cuts and joins of files recorded with the same settings, now copy the original video and audio instead of re-encoding them. With a music bed or edited audio, the video is still copied and only the audio is re-encoded. The export dialog says which path it will take.
- Rendered exports aim for the source bitrate within each quality preset, so a re-encode is no longer larger than the recording it came from.

### Fixed

- Quick Cut no longer writes files that turn grey after the first cut: cuts that start between keyframes are re-encoded instead of spliced.
- Quick Cut keeps AAC audio in MP4 files when it re-encodes exact cuts, instead of switching to Opus.
- MP3 export is no longer offered as ready when this browser cannot encode MP3.
