### Changed

- **Faster exports of videos with many cuts:** recordings from OBS and other screen recorders now keep almost all of their original pictures. In our test, a 5 minute edit with 112 cuts took 55 seconds instead of 3 minutes 37.

### Fixed

- Exporting a video right after transcribing it uses about 2.7 GB less memory, because the speech model is released first.
- Long exports with many cuts use a steady amount of memory instead of filling up the tab.
