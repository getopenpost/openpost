### Fixed

- Deleting a Publication now removes its destinations, thread segments, media links and history. Before, those rows stayed behind in the database. The upgrade removes these leftovers from earlier deletions.

### Changed

- The database enforces the links between Organizations, Workspaces, Publications, destinations, Media, Social Accounts, memberships, sessions and credentials, so deleting one removes what it owns. Workspace, Organization and account deletion check for pending jobs in one database query instead of loading every job.
