### Changed

- Faster video exports on computers with hardware video encoders: exports now measure the device's hardware encoder speed and session capacity, reuse open encoder sessions across longer segments, avoid redrawing untouched frames, keep vertical 4K exports sharp, and fall back to software automatically if hardware encoding is slow or fails.
