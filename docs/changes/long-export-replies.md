### Fixed

- **Agents checking a long export:** `export_preflight` names each reason once with a count, instead of once per cut. On 677 clips the reply went from 223 KB to 2 KB. It no longer suggests moving hundreds of cuts to keyframes.
