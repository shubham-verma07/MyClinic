#!/bin/sh
# restore.sh list | restore.sh <name|latest> <database>
# Reads the private age key from standard input and restores into a NEW database.
# It never touches an existing one: switching over is a separate, deliberate step.
set -eu
: "${BACKUP_REMOTE:?}"
if [ "${1:-}" = list ]; then exec rclone lsf "$BACKUP_REMOTE" --include 'clinic-*.dump.age'; fi
name=${1:?backup name or latest} target=${2:?name of the new database}
[ "$name" = latest ] && name=$(rclone lsf "$BACKUP_REMOTE" --include 'clinic-*.dump.age' | sort | tail -n 1)
[ -n "$name" ] || { echo "No backup found." >&2; exit 1; }
work=$(mktemp -d); trap 'rm -rf "${work:?}"' EXIT
umask 077
cat > "$work/key"
rclone copyto "$BACKUP_REMOTE/$name" "$work/backup.age"
age -d -i "$work/key" -o "$work/backup.dump" "$work/backup.age"
createdb "$target"
pg_restore -d "$target" --exit-on-error "$work/backup.dump"
echo "Restored $name into database $target."
