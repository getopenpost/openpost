### Security

- Tightened custom Video Editor shader checks so loops stay bounded across parenthesized or swizzled counter writes, built-in `out` parameters, 32-bit integer and `mediump` float limits, switch labels and scoped constants.
- Checked custom Video Editor definitions again whenever loaded from the library or an export worker, enforced by types, and timed every playback moment before accepting a shader.
