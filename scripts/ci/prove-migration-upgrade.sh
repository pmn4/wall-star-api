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

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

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