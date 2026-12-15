#!/bin/sh
set -eu
source_dir=${1:-/legacy}
destination=${2:-/data}

if [ ! -s "$source_dir/manager.sqlite" ]; then
  echo "Missing or empty legacy manager.sqlite" >&2
  exit 1
fi
contents=$(ls -A "$destination")
if [ -n "$contents" ]; then
  echo "Refusing to overwrite a non-empty data volume" >&2
  exit 1
fi

# Include hidden files, Git metadata, hard links and SQLite sidecars.
cp -a "$source_dir/." "$destination/"
if [ "$(id -u)" = 0 ]; then
  chown -hR node:node "$destination"
fi
