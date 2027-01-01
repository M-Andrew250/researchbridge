#!/usr/bin/env bash
# Saves the database to one encrypted file: everything in the public
# schema, plus the login accounts. Uploaded files are not included.
#
#   DATABASE_URL=... BACKUP_PASSWORD=... backup.sh <output file>
#
# The output and the workflow's log are public, so nothing here may print
# data, the connection string or the password.
set -euo pipefail
out=$1

fail() { echo "::error::$1"; exit 1; }

DATABASE_URL=$(tr -d '[:space:]' <<<"${DATABASE_URL:-}")
[ -n "$DATABASE_URL" ] || fail "The SUPABASE_DB_URL secret is missing."
[ "${#BACKUP_PASSWORD}" -ge 20 ] || fail "The BACKUP_PASSWORD secret is missing or shorter than 20 characters."
case $DATABASE_URL in
  *YOUR-PASSWORD*) fail "SUPABASE_DB_URL still says [YOUR-PASSWORD]. Replace that, brackets included, with the database password." ;;
  *@db.*.supabase.co*) fail "SUPABASE_DB_URL is the direct connection, which GitHub can't reach. Use the Session pooler one." ;;
  *:6543/*) fail "SUPABASE_DB_URL is the Transaction pooler, which can't be used for backups. Use the Session pooler one." ;;
esac

export PGSSLMODE=${PGSSLMODE:-require}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

dump() {
  pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner "$@" 2>"$work/errors" && return
  # Only the kind of problem: the full message may name the server or user.
  if grep -qi 'password authentication failed\|tenant or user not found' "$work/errors"; then
    fail "The database refused the login. Check the password inside SUPABASE_DB_URL."
  elif grep -qi 'server version mismatch' "$work/errors"; then
    fail "Supabase now runs a newer PostgreSQL. Raise the version in database-backup.yml."
  elif grep -qi 'could not translate\|could not connect\|connection to server' "$work/errors"; then
    fail "Could not connect to the database. Check SUPABASE_DB_URL."
  fi
  fail "The database could not be read (pg_dump failed)."
}

# In this order, so every profile saved has its account in the second file.
dump --schema=public --file="$work/public.dump"
dump --no-privileges --table=auth.users --table=auth.identities --file="$work/accounts.dump"

tar -C "$work" -cf - public.dump accounts.dump \
  | gpg --batch --quiet --yes --pinentry-mode loopback --passphrase-fd 3 \
      --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 \
      --output "$out" 3<<<"$BACKUP_PASSWORD"
echo "Backup made and encrypted."
