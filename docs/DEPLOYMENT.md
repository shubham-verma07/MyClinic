# Deployment

One server with Docker Compose runs everything. PostgreSQL and Redis are on a network that only backend containers can
reach. The backend has no direct route to the internet.

| File | Adds |
|---|---|
| `docker-compose.yml` | The application |
| `docker-compose.tls.yml` | HTTPS with a certificate from Let's Encrypt |
| `docker-compose.backup.yml` | Daily encrypted backups (`BACKUP-RESTORE.md`) |
| `docker-compose.monitoring.yml` | Checks and alerts |

Production uses all four. Set this in `.env`, so that every `docker compose` command includes them:

    COMPOSE_FILE=docker-compose.yml:docker-compose.tls.yml:docker-compose.backup.yml:docker-compose.monitoring.yml

## First deployment

1. Copy the repository to the server and create `.env`:

       cp .env.example .env && chmod 600 .env

2. Give `POSTGRES_PASSWORD`, `APP_DB_PASSWORD` and `JWT_ACCESS_SECRET` a different value each, from
   `openssl rand -hex 32`. The passwords go into database URLs, so keep to letters and digits.
3. Set `APP_PUBLIC_URL` to the public address, for example `https://app.example.com`. Invitation
   links use it. Keep `COOKIE_SECURE=true`, `SWAGGER_ENABLED=false` and `ALLOW_DEMO_SEED=false`.
4. Set up the master key (`ENCRYPTION-ARCHITECTURE.md`), e-mail, HTTPS, backups and the alert address as described below.
5. Start, then create the first Super Admin:

       docker compose up -d --build --wait
       docker compose run --rm seed-admin

6. Sign in. Platform pages stay closed until you turn on two-step sign-in. Save the recovery codes, change the
   password, and remove `SUPER_ADMIN_PASSWORD` from `.env`.

The `migrate` service runs before the API on every start. It applies new migrations and sets the
password of the restricted `clinic_app` role. The API never receives the owner's credentials.

## HTTPS

HTTPS is required: with `COOKIE_SECURE=true`, browsers do not keep the session on a plain HTTP site other than
localhost.

1. Point a DNS record at the server and open ports 80 and 443.
2. Set `DOMAIN=app.example.com`, `TLS_ISSUER=you@example.com` and `APP_PUBLIC_URL=https://app.example.com`.
3. Start with `docker-compose.tls.yml`. Caddy obtains the certificate and renews it. It redirects HTTP, allows TLS 1.2
   and 1.3 only, sends HSTS and passes on the visitor's address.
4. Check it: sign in from another device and compare the address.

       docker compose exec postgres psql -U clinic_owner -d clinic -c \
         "SELECT ip, action FROM audit_logs ORDER BY created_at DESC LIMIT 3"

### With your own proxy instead

Leave out `docker-compose.tls.yml` and forward to `127.0.0.1:8080`. Keep `HTTP_BIND` on `127.0.0.1`, so that nobody
can go around the proxy. It must redirect HTTP to HTTPS, accept TLS 1.2 and 1.3 only, send
`Strict-Transport-Security`, pass on `Host`, and **overwrite** `X-Forwarded-For` and `X-Forwarded-Proto`.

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

## Outbound connections

The backend reaches the internet only through the `egress` proxy, and only the hosts in `egress/allowed-domains.txt`: Meta,
Google, and KMS, SES and S3 in Mumbai. Encryption stays end to end; the proxy sees host names only. After adding a host:
`docker compose up -d --build egress`. `docker compose logs egress` shows refused hosts.

## E-mail

Any provider with SMTP works, for example Amazon SES. Set `MAIL_PROVIDER=smtp`, `MAIL_FROM` and the `SMTP_` values, allow
the host as above, and publish SPF, DKIM and DMARC records for the sender domain. Then invitations and resets go to
the person directly and no longer appear on the admin's screen, and "Forgot your password?" works.

With `MAIL_PROVIDER=none`, links are shown to the admin, who has to pass them on.

## Upgrades

    docker compose exec backup backup.sh
    git pull    # or copy the new version
    docker compose up -d --build --wait

Migrations only move forward. To go back after a schema change, restore the backup. Upgrading from the first release needs
the new `KMS_` values in `.env`. Every Super Admin has to set up two-step sign-in at the next visit.

## Changing secrets

- `APP_DB_PASSWORD`: change `.env`, then `docker compose up -d --wait`. The `migrate` service updates
  the role and the API restarts with the new value.
- `JWT_ACCESS_SECRET`: change `.env`, then `docker compose up -d --wait`. Browsers fetch new access
  tokens by themselves; nobody is signed out.
- `POSTGRES_PASSWORD`: PostgreSQL reads it only when it creates the volume. Run
  `docker compose exec postgres psql -U clinic_owner -d clinic -c '\password'` first, then change `.env`.

- Master and data keys: `ENCRYPTION-ARCHITECTURE.md`.

## Lost Super Admin access

A lost phone: sign in with a recovery code, turn two-step sign-in off and on again. Without codes or password, put a new
`SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in `.env` and run `docker compose run --rm seed-admin`: it creates another
Super Admin and leaves existing accounts alone. Keep two Super Admin accounts from the start, held by different people.

## Managed PostgreSQL

Point `MIGRATION_DATABASE_URL` and `APP_DATABASE_URL` in `docker-compose.yml` to it, and let the
containers reach it (the `data` network has no outside route). The migration role needs
`CREATEROLE`. The API role must stay `clinic_app`: never run the API as the owner or a superuser.

## Monitoring

Create the alert address, which can be any webhook that accepts Alertmanager's JSON:

    mkdir -p secrets && printf %s 'https://hooks.example.com/…' > secrets/alert_webhook_url && chmod 644 secrets/alert_webhook_url

| Alert | Meaning |
|---|---|
| `ApiDown`, `WebsiteDown` | No answer for one minute |
| `DatabaseDown` | The API runs but cannot reach PostgreSQL |
| `CacheDown` | Redis is down; the API works, but slower |
| `BackupTooOld` | No good backup for 26 hours |
| `MonitoringBlind` | The checks themselves do not run |

For Slack or e-mail instead of a webhook, change `monitoring/alertmanager.yml`. **If the whole server is down, it cannot send
an alert.** Add an outside check of `https://<domain>/api/v1/health/ready`.

- `/api/v1/health/live`: the process answers. `/api/v1/health/ready`: 503 when the database is down, 200 with
  `"status":"degraded"` when Redis is down.
- Logs are JSON on standard output. They leave out bodies, headers and query strings. The `requestId` in an error
  response matches `req.id` in the log and the audit entry.

The checklist for going live is in `PRODUCTION-READINESS.md`.
