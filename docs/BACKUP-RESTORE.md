# Backup and restore

All state is in PostgreSQL. `docker-compose.backup.yml` adds a service that makes a backup at start and then daily:

1. `pg_dump`, encrypted while it is written. The readable dump never touches the disk.
2. Upload to S3-compatible storage outside the server, then download and compare.
3. Delete backups older than `BACKUP_KEEP_DAYS`, only after the new one is safe.

The server knows the public key only. **Whoever takes over the server cannot read old backups, and whoever loses
the private key cannot either.** At worst, one day of data is lost. If that is too much, use a managed
database with point-in-time recovery.

## Setup

1. On your own computer, not on the server: `age-keygen -o clinic-backup.key`. Store the file in two safe places.
2. Create a private bucket in another account or with another provider than the server. Turn on versioning or object
   lock, so that stolen server credentials cannot destroy old backups.
3. Create an access key that may list, read, write and delete in this bucket only.
4. Fill in the `BACKUP_` values in `.env` with the public key (`age1…`), bucket and access key. For a bucket outside
   Mumbai, add its host to `egress/allowed-domains.txt`.
5. Add `docker-compose.backup.yml` to `COMPOSE_FILE` and run `docker compose up -d --build --wait`.

You also need the KMS key: encrypted columns in a backup cannot be read without it.

## Restore

The script restores into a **new** database and never touches the current one.

    docker compose exec -T backup restore.sh list
    docker compose exec -T backup restore.sh latest clinic_restored < clinic-backup.key

Check it, for example:

    docker compose exec postgres psql -U clinic_owner -d clinic_restored -c \
      "SELECT (SELECT count(*) FROM clinics) AS clinics, (SELECT max(created_at) FROM audit_logs) AS newest"

Then switch over. This stops the API for a moment and keeps the old database under another name:

    docker compose stop backend retention backup
    docker compose exec postgres psql -U clinic_owner -d postgres \
      -c 'ALTER DATABASE clinic RENAME TO clinic_before_restore' -c 'ALTER DATABASE clinic_restored RENAME TO clinic'
    docker compose up -d --wait

Afterwards repeat patient erasures made since the backup (`PATIENT-PRIVACY.md`), and drop `clinic_before_restore`
once nobody needs it.

**New server:** set it up with the same `.env`, start it once so that the `clinic_app` role exists, then restore as above.

## Rehearse

A backup that was never restored is a hope. Restore into a spare database every three months and note the date and
duration. `./scripts/infra-check.sh` does it with a local storage server: it also checks that the stored file is
unreadable, that another key does not open it, and that all RLS policies come back.

The alert `BackupTooOld` fires when the last good backup is older than 26 hours. **Not yet verified:** a backup to
real off-server storage.
