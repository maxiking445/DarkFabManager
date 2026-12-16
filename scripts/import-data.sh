#!/bin/sh
set -eu
source_dir=${1:-/legacy}
destination=${2:-/data}
staging="$destination/.darkfab-import-in-progress"

if [ ! -s "$source_dir/manager.sqlite" ]; then
  echo "Missing or empty legacy manager.sqlite" >&2
  exit 1
fi
if [ -e "$source_dir/.darkfab-import-in-progress" ] || [ -L "$source_dir/.darkfab-import-in-progress" ]; then
  echo "The source contains an unfinished import" >&2
  exit 1
fi
contents=$(ls -A "$destination")
if [ -n "$contents" ]; then
  echo "Refusing to overwrite a non-empty data volume" >&2
  exit 1
fi

# Keep a marker until all files are in place, so startup can detect a partial import.
mkdir "$staging"
cp -a "$source_dir/." "$staging/"
if [ "$(id -u)" = 0 ]; then
  chown -hR node:node "$staging"
fi
find "$staging" -mindepth 1 -maxdepth 1 -exec mv -t "$destination" -- {} +
rmdir "$staging"
