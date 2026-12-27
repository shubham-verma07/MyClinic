#!/bin/sh
# One encrypted backup, copied off this server. Only the public key is here, so a stolen
# server or bucket cannot open old backups. The readable dump never touches the disk.
set -eu
: "${BACKUP_AGE_RECIPIENT:?public age key}" "${BACKUP_REMOTE:?rclone path, e.g. offsite:bucket/clinic}"
name="clinic-$(date -u +%Y%m%dT%H%M%SZ).dump.age"
work=$(mktemp -d); trap 'rm -rf "${work:?}"' EXIT

# Two steps instead of `pg_dump | age`: sh would hide a failed pg_dump behind a successful age.
mkfifo "$work/pipe"
age -r "$BACKUP_AGE_RECIPIENT" -o "$work/$name" < "$work/pipe" & age_pid=$!
pg_dump -Fc > "$work/pipe"
wait "$age_pid"

rclone copyto "$work/$name" "$BACKUP_REMOTE/$name"
rclone check "$work" "$BACKUP_REMOTE" --include "$name" --one-way --download
# Only our own files, and only after the new one is safe
rclone delete "$BACKUP_REMOTE" --include 'clinic-*.dump.age' --min-age "${BACKUP_KEEP_DAYS:-30}d"

size=$(stat -c %s "$work/$name")
printf 'clinic_backup_last_success_timestamp_seconds %s\nclinic_backup_last_size_bytes %s\n' "$(date +%s)" "$size" > /state/metrics.tmp
mv /state/metrics.tmp /state/metrics
echo "Backup $name stored, $size bytes."
