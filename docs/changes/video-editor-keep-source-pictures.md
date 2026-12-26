### Changed

- H.264 video exports keep the original coded pictures more often instead of re-encoding whole clips: cuts that start in the middle of a group of pictures now encode only the cut frame, higher-bitrate and higher-frame-rate sources keep pictures more reliably, and moving overlays reuse their converted planes when shifted by whole pixels.
- The export dialog's **Details** view (and `export_preflight` for agents) now names why a clip or setting forces rendering (such as Draft quality, high source bitrate, HDR color, HEVC, or CAVLC) and offers one-click fixes like **Use Standard** or **Use High**.
