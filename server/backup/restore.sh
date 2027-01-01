#!/usr/bin/env bash
# Puts a backup into an EMPTY database: a new Supabase project, or plain
# PostgreSQL. It refuses a database that already has tables. The steps
# for a person to follow are in docs/BACKUPS.md.
#
#   TARGET_URL=... BACKUP_PASSWORD=... restore.sh <backup file>
set -euo pipefail
file=$1
: "${TARGET_URL:?Set TARGET_URL to the connection string of the empty database.}"
: "${BACKUP_PASSWORD:?Set BACKUP_PASSWORD to the password the backup was made with.}"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

# Error messages can quote people's details, and this also runs where the
# log is public, so the quoted parts are masked.
run() {
  "$@" 2>"$work/errors" && return
  grep -ohi 'error: .*' "$work/errors" | sed 's/"[^"]*"/"..."/g' | head -5 >&2
  echo "The restore failed." >&2
  exit 1
}
query() { run psql --dbname="$TARGET_URL" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 --command="$1"; }
restore() { run pg_restore --dbname="$TARGET_URL" --no-owner --exit-on-error --single-transaction "$@"; }

gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$file" 3<<<"$BACKUP_PASSWORD" 2>/dev/null \
  | tar -C "$work" -xf - 2>/dev/null \
  || { echo "Could not open the backup: wrong password, or a damaged file." >&2; exit 1; }

tables=$(query "select count(*) from pg_tables where schemaname = 'public'")
if [ "$tables" != 0 ]; then
  echo "This database already has tables. Restore into a new, empty one." >&2
  exit 1
fi

pg_restore --list "$work/accounts.dump" > "$work/accounts.list"
pg_restore --list "$work/public.dump" > "$work/public.list"

# 1. Login accounts, before the trigger that makes a profile for each new
#    one: the profiles come from the backup. Supabase already has the
#    tables; plain PostgreSQL doesn't.
if [ "$(query "select to_regclass('auth.users') is null")" = t ]; then
  query 'create schema if not exists auth'
  grep -v ' TRIGGER ' "$work/accounts.list" > "$work/use.list"
  restore --use-list="$work/use.list" "$work/accounts.dump"
else
  restore --data-only --table=users "$work/accounts.dump"
  restore --data-only --table=identities "$work/accounts.dump"
fi

# 2. Everything else, except what a new project has already: the schema
#    itself, and default permissions only Supabase's own role may set.
grep -v ' SCHEMA - public \| DEFAULT ACL .* supabase_admin$' "$work/public.list" > "$work/use.list"
restore --use-list="$work/use.list" "$work/public.dump"

# 3. The trigger left out above.
if grep ' TRIGGER ' "$work/accounts.list" > "$work/use.list"; then
  restore --use-list="$work/use.list" "$work/accounts.dump"
fi
echo "Restored."
