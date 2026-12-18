### Changed

- The container uses Alpine’s Oils shell and standalone utilities in place of BusyBox. Update custom scripts that invoke BusyBox applets directly. The health endpoint now accepts HEAD probes from GNU Wget.
