#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "${BASH_SOURCE[0]}")"

echo 'Updating DarkFabManager from the current branch...'
git pull --ff-only

echo 'Building the Docker image with current base images...'
docker compose build --pull manager

echo 'Recreating and starting DarkFabManager...'
docker compose up -d --force-recreate manager

echo 'Waiting for DarkFabManager to become ready...'
for _ in {1..30}; do
  if curl --fail --silent http://127.0.0.1:3000/api/health >/dev/null; then
    echo 'DarkFabManager is ready at http://127.0.0.1:3000'
    exit 0
  fi
  sleep 1
done

echo 'DarkFabManager did not become ready. Recent container logs:' >&2
docker compose logs --tail=50 manager >&2
exit 1
