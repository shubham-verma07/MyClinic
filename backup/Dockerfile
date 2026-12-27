# Same major version as the server: pg_dump refuses newer servers
FROM postgres:18-alpine
RUN apk add --no-cache age rclone busybox-extras
COPY backup.sh restore.sh loop.sh /usr/local/bin/
RUN mkdir -p /state && chown postgres:postgres /state
USER postgres
# No config file: the remote comes from environment variables
ENV RCLONE_CONFIG=/dev/null RCLONE_LOG_LEVEL=ERROR
ENTRYPOINT []
CMD ["loop.sh"]
