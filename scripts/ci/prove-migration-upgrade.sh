#!/usr/bin/env bash
# Apply base-branch migrations on a fresh DB, then run HEAD migrations (upgrade path).
set -euo pipefail

BASE_REF="${1:-origin/main}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

if ! git rev-parse --verify "$BASE_REF" >/dev/null 2>&1; then
  echo "prove-migration-upgrade: unknown git ref: $BASE_REF" >&2
  exit 1
fi

restore_migrations() {
  if git rev-parse --verify HEAD >/dev/null 2>&1; then
    git checkout HEAD -- migrations
    git clean -fd -- migrations/
  fi
}

database_url_host() {
  local url="$1"
  local without_scheme="${url#*://}"
  local after_auth="${without_scheme#*@}"
  if [ "$after_auth" = "$without_scheme" ]; then
    after_auth="$without_scheme"
  fi
  local hostport="${after_auth%%/*}"
  echo "${hostport%%:*}"
}

assert_disposable_database() {
  local url="${DATABASE_URL_MIGRATE:-${DATABASE_URL:-}}"
  if [ -z "$url" ]; then
    echo "prove-migration-upgrade: DATABASE_URL or DATABASE_URL_MIGRATE must be set" >&2
    exit 1
  fi
  local host
  host="$(database_url_host "$url")"
  if [ "$host" = "localhost" ] || [ "$host" = "127.0.0.1" ]; then
    return 0
  fi
  if [ "${CI:-}" = "true" ] && { [ "$host" = "localhost" ] || [ "$host" = "127.0.0.1" ]; }; then
    return 0
  fi
  echo "prove-migration-upgrade: refusing to run against database host \"${host}\". Use localhost or 127.0.0.1, or set CI=true with the CI Postgres service URL." >&2
  exit 1
}

assert_disposable_database

TMP="$(mktemp -d)"
trap 'restore_migrations; rm -rf "$TMP"' EXIT

cp -a migrations "$TMP/head-migrations"
mkdir -p "$TMP/base-migrations"

while IFS= read -r path; do
  [[ -z "$path" ]] && continue
  name="$(basename "$path")"
  git show "$BASE_REF:$path" >"$TMP/base-migrations/$name"
done < <(git ls-tree --name-only "$BASE_REF" migrations/)

rm -rf migrations
mkdir migrations
if compgen -G "$TMP/base-migrations/*" >/dev/null; then
  cp "$TMP/base-migrations"/* migrations/
fi

echo "prove-migration-upgrade: migrating fresh database to base ($BASE_REF)"
npm run migrate

rm -rf migrations
cp -a "$TMP/head-migrations" migrations

echo "prove-migration-upgrade: applying PR migrations on same database"
npm run migrate

echo "prove-migration-upgrade: OK"