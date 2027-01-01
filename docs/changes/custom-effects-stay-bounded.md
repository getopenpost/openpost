### Security

- Tightened custom Video Editor shader checks so loops stay bounded across parenthesized or swizzled counter writes, `out` parameters, precision-specific integer and floating-point limits, switch labels, scoped constants and inferred-size arrays.
- Kept refused custom definitions in the project and gallery with their reason instead of dropping them on save, cleared prior project registrations on open, froze checked definitions, enforced checks by type across storage, library and export workers, and timed every playback moment without re-timing page-vetted shaders during export.
