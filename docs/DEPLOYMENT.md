# Deployment

One server with Docker Compose runs everything. Only Nginx publishes a port. PostgreSQL, Redis, the
API and the web app have no internet access. PostgreSQL and Redis are on a network that only
backend containers can reach.

## First deployment

1. Copy the repository to the server and create `.env`:

       cp .env.example .env && chmod 600 .env

2. Give `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` and `JWT_ACCESS_SECRET` a different value each, from
   `openssl rand -hex 32`. The passwords go into database URLs, so keep to letters and digits.
3. Set `APP_PUBLIC_URL` to the public address, for example `https://app.example.com`. Invitation
   links use it. Keep `COOKIE_SECURE=true`, `SWAGGER_ENABLED=false` and `ALLOW_DEMO_SEED=false`.
4. Start, then create the first Super Admin:

       docker compose up -d --build --wait
       docker compose run --rm seed-admin

5. Sign in, change the password under My account, and remove `SUPER_ADMIN_PASSWORD` from `.env`.

The `migrate` service runs before the API on every start. It applies new migrations and sets the
password of the restricted `clinic_app` role. The API never receives the owner's credentials.

## HTTPS

HTTPS is required: with `COOKIE_SECURE=true`, browsers do not keep the session on a plain HTTP site
other than localhost. The stack does not include certificates. Run a TLS proxy on the server and forward
to `127.0.0.1:8080`. Keep `HTTP_BIND` on `127.0.0.1`, so that nobody can go around the proxy.

The proxy must:

- redirect HTTP to HTTPS, and accept TLS 1.2 and 1.3 only
- send `Strict-Transport-Security`
- pass on `Host`, and **overwrite** `X-Forwarded-For` and `X-Forwarded-Proto`

Example for Nginx on the host:

    server {
        listen 80;
        server_name app.example.com;
        return 301 https://$host$request_uri;
    }
    server {
        listen 443 ssl;
        server_name app.example.com;
        ssl_certificate     /etc/letsencrypt/live/app.example.com/fullchain.pem;
        ssl_certificate_key /etc/letsencrypt/live/app.example.com/privkey.pem;
        ssl_protocols TLSv1.2 TLSv1.3;
        add_header Strict-Transport-Security "max-age=31536000" always;
        location / {
            proxy_pass http://127.0.0.1:8080;
            proxy_set_header Host $http_host;
            proxy_set_header X-Forwarded-For $remote_addr;
            proxy_set_header X-Forwarded-Proto $scheme;
        }
    }

**Then let the bundled Nginx use the real client address.** Rate limits and the audit log depend on it.
Without this step all visitors share one address and one login limit. Find the address from which the host
reaches the container:

    docker network inspect clinic_public -f '{{(index .IPAM.Config 0).Gateway}}'

Add it to the `server` block in `nginx/nginx.conf` and run `docker compose restart nginx`:

    set_real_ip_from 172.18.0.1;    # the address printed above
    real_ip_header X-Forwarded-For;

Check the address again if the Docker network was recreated. Never list a range that visitors can connect
from, or they could choose their own address. To verify, sign in from another device and compare:

    docker compose exec postgres psql -U clinic_owner -d clinic -c \
      "SELECT ip, action FROM audit_logs ORDER BY created_at DESC LIMIT 3"

## Upgrades

    docker compose exec -T postgres pg_dump -U clinic_owner -Fc clinic > before-upgrade.dump
    git pull    # or copy the new version
    docker compose up -d --build --wait

Migrations only move forward. To go back after a schema change, restore the dump.

## Backup and restore

All state is in PostgreSQL. Redis holds only cache and rate-limit counters. Schedule this daily, and
copy the file off the server:

    docker compose exec -T postgres pg_dump -U clinic_owner -Fc clinic > clinic-$(date +%F).dump

Restore replaces the current database:

    docker compose stop backend
    docker compose exec -T postgres dropdb -U clinic_owner --force clinic
    docker compose exec -T postgres createdb -U clinic_owner clinic
    docker compose exec -T postgres pg_restore -U clinic_owner -d clinic --exit-on-error < clinic-2026-12-27.dump
    docker compose up -d --wait

On a new server, first run `docker compose up -d --wait` once: the dump refers to the `clinic_app` role,
which the first start creates.

## Changing secrets

- `APP_DB_PASSWORD`: change `.env`, then `docker compose up -d --wait`. The `migrate` service updates
  the role and the API restarts with the new value.
- `JWT_ACCESS_SECRET`: change `.env`, then `docker compose up -d --wait`. Browsers fetch new access
  tokens by themselves; nobody is signed out.
- `POSTGRES_PASSWORD`: PostgreSQL reads it only when it creates the volume. Run
  `docker compose exec postgres psql -U clinic_owner -d clinic -c '\password'` first, then change `.env`.

## Lost Super Admin password

There is no reset for Super Admins. Put a new `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in `.env` and
run `docker compose run --rm seed-admin`: it creates another Super Admin and leaves existing accounts alone.
Keep two Super Admin accounts from the start, held by different people.

## Managed PostgreSQL

Point `MIGRATION_DATABASE_URL` and `APP_DATABASE_URL` in `docker-compose.yml` to it, and let the
containers reach it (the `data` network has no outside route). The migration role needs
`CREATEROLE`. The API role must stay `clinic_app`: never run the API as the owner or a superuser.

## Monitoring

- `GET /api/v1/health/ready` answers 503 when the database is down. With Redis down it answers 200 with
  `"status":"degraded"`: the API keeps working without its cache and counts rate limits in memory.
- Logs are JSON on standard output (`docker compose logs backend`). They leave out bodies, headers and
  query strings. The `requestId` in an error response matches `req.id` in the log and the audit entry.

## Before going live

- [ ] HTTPS works and `X-Forwarded-For` gives real addresses in the `ip` column of `audit_logs`
- [ ] `.env` is readable by its owner only and is not in version control
- [ ] Swagger and the demo seed are off
- [ ] A backup was restored successfully on another machine
- [ ] An alert watches `/api/v1/health/ready`
