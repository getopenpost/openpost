#!/bin/sh
# Runs OpenPost as the unprivileged openpost user. PostgreSQL refuses to run
# as root, and v7 installs often ran with `user: 0:0`, leaving root-owned
# files in /data.
set -eu

if [ "$(id -u)" != "0" ]; then
	exec "$@"
fi

data=/data
if [ -d "$data" ]; then
	# Fast path: a tree whose top two levels are already owned correctly is
	# left alone, so large media folders are not walked on every start.
	if [ -n "$(find "$data" -maxdepth 2 \( ! -user openpost -o ! -group openpost \) -print 2>/dev/null | head -n 1)" ]; then
		echo "openpost-entrypoint: giving ownership of $data to the openpost user" >&2
		chown -R openpost:openpost "$data"
	fi
fi

exec su-exec openpost "$@"
