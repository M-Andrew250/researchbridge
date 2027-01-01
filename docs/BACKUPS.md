# Database backups

Every night at about 02:41 (Kigali), GitHub saves an encrypted copy of the
database, tests that it can be restored, and keeps it for 30 days.

**Included:** every table (enrolments, payments, trainings, waitlists,
courses, messages, settings) and the login accounts with their passwords
(still hashed), so people can log in as before.

**Not included:** uploaded files (thesis documents, course materials,
certificate logo and signature, profile photos). Keep your own copies.

## Setting it up

In GitHub: **Settings → Secrets and variables → Actions → New repository
secret**. Add two:

| Name | Value |
|---|---|
| `SUPABASE_DB_URL` | In Supabase click **Connect**, choose **Session pooler**, copy the connection string, and replace `[YOUR-PASSWORD]` (brackets too) with the database password |
| `BACKUP_PASSWORD` | A long password of your own, at least 20 characters |

Save `BACKUP_PASSWORD` somewhere safe outside GitHub. GitHub never shows
it again, and **without it no backup can be opened, by anyone**. After
changing it, older backups still need the old one.

Don't know the database password? Reset it in Supabase's **Database**
settings, using only letters and numbers. The website doesn't use it, so
nothing else breaks.

Then open **Actions → Nightly database backup → Run workflow**. A green
tick means the backup was made and a test restore worked.

## Checking on it

GitHub emails you when a run fails. It also pauses scheduled workflows in
a public repository after 60 days without any commits: open **Actions**
and click **Enable workflow**. The daily and weekly reminder emails stop
in the same way.

## Restoring

Always restore into a **new, empty** Supabase project, never over the live
one. The script refuses a database that already has tables.

You need [PostgreSQL 17](https://www.postgresql.org/download/) and Git
Bash on your computer.

1. On GitHub, open **Actions → Nightly database backup**, choose a run from
   before the problem, and download the file under **Artifacts**. Unzip it
   to get `database-backup.gpg`.
2. Create a new Supabase project, and copy its **Session pooler**
   connection string with its password filled in.
3. In Git Bash, in the project's folder (change the paths if yours differ):

   ```bash
   export PATH="/c/Program Files/PostgreSQL/17/bin:$PATH"
   read -rsp 'New project connection string: ' TARGET_URL; echo
   read -rsp 'Backup password: ' BACKUP_PASSWORD; echo
   export TARGET_URL BACKUP_PASSWORD
   bash server/backup/restore.sh ~/Downloads/database-backup.gpg
   ```

   Nothing shows while you paste. It ends with `Restored.`

**To get back a few deleted rows,** find them in the new project's Table
Editor, copy them to the live one, then delete the new project.

**To replace a lost project,** also:

- recreate the file storage by running the `storage` statements from these
  migrations in the SQL Editor: `20260705120000`, `20260710120000`,
  `20260714120000`, `20260715120000`, and create the private
  `course-materials` bucket; then upload the files again;
- point the site at the new project: the Supabase URL and keys used by the
  website and in the API's environment on Render;
- set the Site URL and redirect URLs again under **Authentication**;
- put the new connection string in the `SUPABASE_DB_URL` secret.
