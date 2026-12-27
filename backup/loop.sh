#!/bin/sh
# A backup at start and then every day. A failure is retried hourly and shows up as an old timestamp.
set -u
httpd -p 9100 -h /state
while true; do
  if backup.sh; then sleep 86400 & else echo "Backup failed; next try in one hour." >&2; sleep 3600 & fi
  wait $!
done
