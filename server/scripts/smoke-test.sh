#!/usr/bin/env bash
# Runs an image the way it runs in production and tries the main things.
# Usage: scripts/smoke-test.sh <image> [port]
set -euo pipefail

image=$1
port=${2:-38473}
name="shelfmate-smoke-$$"
base="http://127.0.0.1:$port"
hardened=(--read-only --cap-drop ALL --security-opt no-new-privileges --memory 256m --memory-swap 256m --pids-limit 100)

clean() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker volume rm "$name-data" "$name-backup" "$name-restored" >/dev/null 2>&1 || true
}
trap clean EXIT

fail() {
  echo "Smoke test failed: $1" >&2
  docker logs "$name" >&2 || true
  exit 1
}

start() {
  docker run -d --name "$name" "${hardened[@]}" --health-interval 1s -e MIN_FREE_MB=100 \
    -p "127.0.0.1:$port:3000" -v "$1:/data" -v "$name-backup:/backup" "$image" >/dev/null
  for _ in $(seq 30); do
    [ "$(docker inspect -f '{{.State.Health.Status}}' "$name")" = healthy ] && return
    sleep 1
  done
  fail 'not healthy'
}

tool() { docker exec "$name" node src/cli.ts "$@"; }

# call <expected status> <curl arguments>: prints the answer
call() {
  local expected=$1 answer
  shift
  answer=$(curl -sS -w '\n%{http_code}' "$@") || fail 'no answer'
  [ "${answer##*$'\n'}" = "$expected" ] || fail "expected $expected, got $answer"
  echo "${answer%$'\n'*}"
}

connect() {
  call 201 "$base/api/v1/connect" -d "{\"code\":\"$code\"}" | sed -E 's/.*"token":"([^"]+)".*/\1/'
}

start "$name-data"
[ "$(docker exec "$name" id -u)" != 0 ] || fail 'runs as root'
docker exec "$name" sh -c 'touch /app/x' 2>/dev/null && fail 'the root file system is writable'

code=$(tool create-space Smoke | sed -n 's/^Code: //p')
auth="Authorization: Bearer $(connect)"
call 200 "$base/api/v1/activate" -H "$auth" -d '{"seq":0}' >/dev/null

photo=$(mktemp)
printf '\xff\xd8\xff\xe0smoke' >"$photo"
hash=$(sha256sum "$photo" | cut -d' ' -f1)
call 204 -X PUT "$base/api/v1/photos/$hash" -H "$auth" --data-binary "@$photo" >/dev/null
rm "$photo"
box='{"kind":"box","uid":"00000000-0000-4000-8000-000000000001","updatedAt":1,"data":{"name":"Smoke","description":"","category":null,"photo":"'$hash'","createdAt":"2026-01-01 00:00:00"}}'
call 200 "$base/api/v1/changes" -H "$auth" -d "{\"changes\":[$box]}" >/dev/null

tool backup /backup
docker stop "$name" >/dev/null
[ "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0 ] || fail 'did not stop cleanly'
[ "$(docker logs "$name" 2>&1)" = $'Listening on port 3000\nStopped' ] || fail 'unexpected log'
docker rm "$name" >/dev/null

docker run --rm "${hardened[@]}" -v "$name-restored:/data" -v "$name-backup:/backup:ro" "$image" \
  node src/cli.ts restore-backup /backup
start "$name-restored"
auth="Authorization: Bearer $(connect)"
call 200 "$base/api/v1/changes" -H "$auth" | grep -q '"name":"Smoke"' || fail 'the record is gone'
[ "$(curl -sS "$base/api/v1/photos/$hash" -H "$auth" | sha256sum | cut -d' ' -f1)" = "$hash" ] || fail 'the photo is gone'
echo 'Smoke test passed'
