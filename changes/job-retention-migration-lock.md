### Fixed

- Self-hosting: upgrading no longer fails at migration 183 on servers with a large jobs table. The migration no longer rewrites every job row, and migrations may run longer than the 10-second database read limit that app requests keep.
