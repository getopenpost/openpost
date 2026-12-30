### Fixed

- **Export a long video again after a small change:** the Video Editor now keeps the finished parts of the whole video, up to its storage limit, and renders only what changed. Before, it kept the first 24 MB and rendered the rest again.
- **Memory while checking the mix:** a speech model that only waits is unloaded first, which frees about 2.7 GB.
