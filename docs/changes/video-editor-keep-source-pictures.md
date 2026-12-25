### Changed

- H.264 video exports keep the original coded pictures much more often instead of re-encoding whole clips: cuts that start in the middle of a group of pictures now encode only the cut frame, recordings with B-frames (such as OBS and cameras) keep their pictures under titles and captions, linear fades and dissolves splice directly without rendering the surrounding clip, and larger, moving, or small picture-in-picture overlays edit only the area they cover.
- The export dialog's **Details** view (and `export_preflight` for agents) now names why a clip or setting forces rendering (such as Draft quality, high source bitrate, HDR color, HEVC, or CAVLC) and offers one-click fixes like **Use Standard** or **Use High**.
