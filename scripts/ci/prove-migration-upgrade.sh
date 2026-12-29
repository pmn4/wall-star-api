#!/usr/bin/env bash
# Apply base-branch migrations on a fresh DB, then run HEAD migrations (upgrade path).
set -euo pipefail

BASE_REF="${1:-origin/main}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

verify_base_ref() {
  if git cat-file -e "${BASE_REF}^{commit}" 2>/dev/null; then
    return 0
  fi
  echo "prove-migration-upgrade: base ref does not resolve to a commit: ${BASE_REF}" >&2
  exit 1
}

verify_base_ref

assert_clean_migrations_dir() {
  if [ -n "$(git status --porcelain -- migrations)" ]; then
    echo "prove-migration-upgrade: migrations/ has uncommitted or untracked changes; commit or stash them before running." >&2
    exit 1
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
assert_clean_migrations_dir

TMP="$(mktemp -d)"
HEAD_SNAPSHOT="${TMP}/head-migrations"

restore_migrations() {
  if [ -d "$HEAD_SNAPSHOT" ]; then
    rm -rf migrations
    cp -a "$HEAD_SNAPSHOT" migrations
  fi
}

trap 'restore_migrations; rm -rf "$TMP"' EXIT

cp -a migrations "$HEAD_SNAPSHOT"
mkdir -p "${TMP}/base-migrations"

while IFS= read -r path; do
  [[ -z "$path" ]] && continue
  name="$(basename "$path")"
  git show "$BASE_REF:$path" >"${TMP}/base-migrations/$name"
done < <(git ls-tree --name-only "$BASE_REF" migrations/)

rm -rf migrations
mkdir migrations
if compgen -G "${TMP}/base-migrations/*" >/dev/null; then
  cp "${TMP}/base-migrations"/* migrations/
fi

echo "prove-migration-upgrade: migrating fresh database to base ($BASE_REF)"
npm run migrate

rm -rf migrations
cp -a "$HEAD_SNAPSHOT" migrations

echo "prove-migration-upgrade: applying PR migrations on same database"
npm run migrate

echo "prove-migration-upgrade: OK"