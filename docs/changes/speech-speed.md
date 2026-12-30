### Improved

- **Faster local transcription and cut checks on long recordings.** Parakeet transcription now skips long silent stretches, overlaps WebGPU encoding with parallel CPU decoding, collects pause levels in the same audio decode pass, and streams model weights without duplicate heap copies. Cut checks now listen only around uncached cuts and reuse unchanged cuts across edits, including ripple shifts. Long transcriptions save periodic checkpoints and resume from uncovered ranges when restarted.
