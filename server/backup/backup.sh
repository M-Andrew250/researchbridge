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

source "$(dirname "$0")/url.sh"
DATABASE_URL=$(clean_url "${DATABASE_URL:-}")
[ -n "$DATABASE_URL" ] || fail "The SUPABASE_DB_URL secret is missing."
[ "${#BACKUP_PASSWORD}" -ge 20 ] || fail "The BACKUP_PASSWORD secret is missing or shorter than 20 characters."
case $DATABASE_URL in
  *YOUR-PASSWORD*) fail "SUPABASE_DB_URL still says [YOUR-PASSWORD]. Replace that, brackets included, with the database password." ;;
  *@db.*.supabase.co*) fail "SUPABASE_DB_URL is the direct connection, which GitHub can't reach. Use the Session pooler one." ;;
  *:6543/*) fail "SUPABASE_DB_URL is the Transaction pooler, which can't be used for backups. Use the Session pooler one." ;;
  *://postgres:*@*.pooler.supabase.com*) fail "The user name in SUPABASE_DB_URL is incomplete: it must be postgres, a dot, then the project's code. Copy the whole Session pooler line again and change only [YOUR-PASSWORD]." ;;
  postgres://*:*@*:5432/* | postgresql://*:*@*:5432/* | postgres*://*@127.0.0.1:*) ;;
  *) fail "SUPABASE_DB_URL is not a complete connection line. It must start with postgresql:// and end with :5432/postgres." ;;
esac

export PGSSLMODE=${PGSSLMODE:-require}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

dump() {
  pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner "$@" 2>"$work/errors" && return
  # Only the kind of problem: the full message may name the server or user.
  if grep -qi 'ENOTFOUND\|tenant.*not found' "$work/errors"; then
    fail "Supabase doesn't know this project at this address. Copy the whole Session pooler line again and change only [YOUR-PASSWORD]. Also check the project isn't paused."
  elif grep -qi 'authentication failed\|authentication error\|wrong password' "$work/errors"; then
    fail "The database refused the login. Check the password inside SUPABASE_DB_URL."
  elif grep -qi 'circuit breaker\|too many' "$work/errors"; then
    fail "Supabase is blocking logins for now after too many attempts. Wait 15 minutes, check the password, and try again."
  elif grep -qi 'server version mismatch' "$work/errors"; then
    fail "Supabase now runs a newer PostgreSQL. Raise the version in database-backup.yml."
  elif grep -qi 'could not translate' "$work/errors"; then
    fail "The address in SUPABASE_DB_URL doesn't exist. Copy the whole Session pooler line again and change only [YOUR-PASSWORD]."
  elif grep -qi 'timeout\|timed out\|refused\|unreachable' "$work/errors"; then
    fail "The database didn't answer. Check in Supabase that the project isn't paused, then try again."
  elif grep -qi 'connection to server' "$work/errors"; then
    # Supabase's short error code, e.g. (EAUTH), is safe to show.
    fail "Supabase refused the connection $(grep -om1 '([A-Z_]*)' "$work/errors" || true). Check SUPABASE_DB_URL."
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
