#!/usr/bin/env bash
# Proves a new backup can be restored: puts it into the empty database at
# TARGET_URL (plain PostgreSQL, thrown away afterwards) and checks that no
# table which has rows in the live database came back empty.
set -euo pipefail
file=$1
here=$(dirname "$0")

psql --dbname="$TARGET_URL" --no-psqlrc --quiet --set=ON_ERROR_STOP=1 <<'SQL'
-- Supabase's own roles, which the saved permissions mention.
create role anon; create role authenticated; create role service_role;
create schema extensions; create extension pgcrypto with schema extensions;
SQL
bash "$here/restore.sh" "$file"

# One line per table with rows, e.g. "public.profiles".
filled() {
  psql --dbname="$1" --no-psqlrc --quiet --tuples-only --no-align --set=ON_ERROR_STOP=1 2>/dev/null <<'SQL' | LC_ALL=C sort
select format('select %L where exists (select 1 from %I.%I)', schemaname || '.' || tablename, schemaname, tablename)
  from pg_tables where schemaname = 'public' or (schemaname = 'auth' and tablename in ('users', 'identities')) \gexec
SQL
}
source "$here/url.sh"
DATABASE_URL=$(clean_url "$DATABASE_URL")
live=$(PGSSLMODE=${PGSSLMODE:-require} filled "$DATABASE_URL") || { echo "::error::Could not read the live database to compare."; exit 1; }
restored=$(filled "$TARGET_URL")
missing=$(LC_ALL=C comm -23 <(echo "$live") <(echo "$restored"))
if [ -z "$live" ] || [ -n "$missing" ]; then
  echo "::error::The backup is incomplete. Empty after restoring: ${missing:-everything}"
  exit 1
fi
echo "Test restore passed."
