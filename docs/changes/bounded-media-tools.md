### Security

- Video analysis, AI video previews, and Bluesky GIF uploads now reject playlist files disguised as media and run with bounded concurrency, memory, and output limits.
- Videos larger than 8K still report metadata without decoding a poster frame, and Bluesky GIF conversions scale within 1280x1280 and stream through temporary storage instead of buffering the full MP4 in memory.
