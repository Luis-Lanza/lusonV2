# Production server deployment — `luson-server`

This page documents the real deployment of the company's system on the Debian host
`luson-server`: reachable **only** through the Tailscale tailnet `taildc0df1.ts.net`,
with the image built by GitHub Actions and published to GHCR, and the production
deployment run manually from an operator laptop over the tailnet. The local trial stays
exactly as [the local deployment guide](local-deployment.md) describes it.

## Topology and requirements

| Item | Value |
| --- | --- |
| Host | Debian host `luson-server` |
| Tailnet | `taildc0df1.ts.net` |
| Server tailnet IP | `100.87.2.50` |
| Origin | `https://luson-server.taildc0df1.ts.net`, port `443` |
| Repository checkout on the server | `/home/luson-server/luson`, cloned with the read-only deploy key `~/.ssh/luson_deploy` scoped to this repository |
| Private secrets directory | `/home/luson-server/luson-secrets`, mode `0700`, files mode `0600` owned by uid `1000` |
| Systemd unit | `luson.service` |
| Forced deploy command | `/usr/local/bin/luson-deploy` |
| Laptop deploy script | `deploy/deploy-from-laptop.sh` |

The server runs Docker 29.10.2 with Compose v5.8.1 and Tailscale 1.106.6. There is no
Coolify and no image build on the server: the host has 1.9 GiB of RAM and a Celeron, so
GitHub Actions builds the complete image (web bundle plus the four Go binaries) and
publishes it to GHCR. The server only runs an immutable tag with the `compose.yaml` of
the deployed commit; `/usr/local/bin/luson-deploy` keeps the checkout at that commit.
GitHub Actions does not deploy: an operator with a laptop pulls the image from GHCR at
the laptop's own speed (~5 MB/s) and streams it to the server over the tailnet, because
the server's outbound connection to GHCR is ~20 KB/s.

**Only Tailscale reaches the application.** The app port is published on the server's
`tailscale0` address (`LUSON_BIND_ADDRESS=100.87.2.50`), never on `0.0.0.0` and never on
the physical interface. A computer that is not on the tailnet cannot connect.

**No variable of this deployment changes the local trial.** With `LUSON_BIND_ADDRESS`
and `LUSON_IMAGE` unset, `compose.yaml` publishes on `127.0.0.1` and runs
`luson-local:latest` exactly as before; the two optional variables are listed in
[the local deployment guide](local-deployment.md). Nothing here writes a credential,
password, DSN or key into the repository: every value below is a placeholder or a
private file path.

## Private secrets directory

Everything private lives in `/home/luson-server/luson-secrets` (`0700`, files `0600`
owned by uid `1000`). Nothing in it is committed, and no value is passed in a command
argument or in the repository.

| File | Content |
| --- | --- |
| `luson.env` | Non-secret Compose configuration (below) |
| `deploy.env` | The immutable image tag of the deployed commit, written by `/usr/local/bin/luson-deploy`: `LUSON_IMAGE=ghcr.io/luis-lanza/lusonv2:<commit-sha>` |
| `db_password` | Password of the PostgreSQL superuser `luson` (mounted as the Compose secret `database_password` through `LUSON_DB_PASSWORD_FILE`) |
| `database_url` | Private DSN for the `luson_app` role, with `sslmode=disable` on the private `luson` network (mounted as `database_url` through `LUSON_DATABASE_URL_FILE`) |
| `app_password` | Password of the application role `luson_app`, used to compose `database_url`; never mounted into the app container |
| `admin_password` | Password of the first administrator, read only by the `importer` run (`LUSON_ADMIN_PASSWORD_FILE`) |
| `tls_cert` | Tailscale certificate for `luson-server.taildc0df1.ts.net` (`LUSON_TLS_CERT_FILE`) |
| `tls_key` | Private key for that certificate (`LUSON_TLS_KEY_FILE`) |

`luson.env` holds only paths and non-secret settings:

```text
LUSON_PROFILE=production
LUSON_ORIGIN=https://luson-server.taildc0df1.ts.net
LUSON_HTTPS_PORT=443
LUSON_BIND_ADDRESS=100.87.2.50
LUSON_APP_UID=1000
LUSON_APP_GID=1000
LUSON_REQUEST_LOG=1
LUSON_DB_PASSWORD_FILE=/home/luson-server/luson-secrets/db_password
LUSON_DATABASE_URL_FILE=/home/luson-server/luson-secrets/database_url
LUSON_TLS_CERT_FILE=/home/luson-server/luson-secrets/tls_cert
LUSON_TLS_KEY_FILE=/home/luson-server/luson-secrets/tls_key
```

`LUSON_STARTUP_TIMEOUT_SECONDS` is documented in `docs/local-deployment.md`, but the
current `compose.yaml` does not forward it into the app container, so setting it in
`luson.env` has no effect and the default applies.

The application role `luson_app` is not the `luson` superuser and is created once by
hand before the first startup; [the application role](database-role.md) states what it
needs and the exact grants. The DSN names that role and its transport mode, as
[the local deployment guide](local-deployment.md) explains.

## TLS certificate and renewal

The production certificate is issued by Tailscale for the server's tailnet name:

```sh
tailscale cert \
  --cert-file /home/luson-server/luson-secrets/tls_cert \
  --key-file /home/luson-server/luson-secrets/tls_key \
  luson-server.taildc0df1.ts.net
```

The certificate was issued on 2026-12-23 and is valid until 2027-03-23. `luson.env`
points Compose at those two files with `LUSON_TLS_CERT_FILE` and `LUSON_TLS_KEY_FILE`,
and the origin is `https://luson-server.taildc0df1.ts.net` on port `443`.

Because the certificate expires, a scheduled renewal runs before the expiry date — not
on the day it lapses. A daily systemd timer (or equivalent cron entry) runs the same
`tailscale cert` command; when the files change, the job fixes their ownership and mode
(`uid 1000`, `0600`) and restarts `luson.service` so the app reloads them. The timer is
installed on the host, not in this repository, and it logs only its own success or
failure — never the key or the certificate body.

## `luson.service`

The unit wraps `docker compose` with both environment files, so a restart is the whole
resume operation for a deployment:

```ini
[Unit]
Description=luson production compose stack
Requires=docker.service
After=docker.service network-online.target tailscaled.service
Wants=network-online.target

[Service]
Type=oneshot
RemainAfterExit=yes
User=luson-server
WorkingDirectory=/home/luson-server/luson
Environment=HOME=/home/luson-server
ExecStart=/usr/bin/docker compose -f compose.yaml --env-file /home/luson-server/luson-secrets/luson.env --env-file /home/luson-server/luson-secrets/deploy.env up -d --remove-orphans
ExecStop=/usr/bin/docker compose -f compose.yaml --env-file /home/luson-server/luson-secrets/luson.env --env-file /home/luson-server/luson-secrets/deploy.env down
TimeoutStartSec=300

[Install]
WantedBy=multi-user.target
```

`docker compose down` without `--volumes` stops and removes the containers but keeps the
named `pgdata` volume, so a restart never discards the database. Because
`/usr/local/bin/luson-deploy` checks out the deployed SHA before restarting the unit,
the relative `-f compose.yaml` resolves to that commit's file. The `luson-server`
account owns the checkout and the secrets directory and can reach the Docker socket; its
only sudo privilege is the single line under "Host authorization" below.

## `/usr/local/bin/luson-deploy`

`/usr/local/bin/luson-deploy` is the forced command of the deployment key in
`authorized_keys`. Its canonical source is `deploy/luson-deploy.sh` in this repository,
a POSIX `/bin/sh` script installed on the host as `/usr/local/bin/luson-deploy`
(`root:root`, mode `0755`). It accepts exactly two argument strings, `deploy <sha>` and
`deploy-stream <sha>`, where `<sha>` is a full 40-character lowercase hexadecimal
commit SHA; any other input is refused with exit `2` before touching the deployment.

`deploy-stream <sha>` reads a Docker image archive from stdin (`docker save | gzip`;
a plain or compressed tar, as `docker load` accepts), runs `docker load` into the local
daemon and then requires `ghcr.io/luis-lanza/lusonv2:<sha>` to exist locally with
`docker image inspect`. If `docker load` fails or the image is missing, it prints
`luson-deploy: loading image failed` to stderr and exits `1` without taking a backup or
touching the checkout, `deploy.env` or the unit. The stream is always consumed, also
when the deploy turns out to be a no-op. After loading, `deploy-stream` follows the
same flow as `deploy` except that it never runs `docker pull` for the target image
because the image is already in the local daemon. It is the subcommand the laptop
script `deploy/deploy-from-laptop.sh` invokes: the laptop pulls the image from GHCR and
streams it to the server, because the server's outbound path to GHCR is ~20 KB/s while
a 33 MB `docker pull` on the host is slow and a laptop reaches GHCR quickly.
`deploy <sha>` remains the alternative path that pulls the image on the server itself
(slow, ~20 KB/s).

Its paths and parameters are environment variables with the production values as
defaults:

| Variable | Production default |
| --- | --- |
| `LUSON_DEPLOY_REPO` | `/home/luson-server/luson` |
| `LUSON_DEPLOY_SECRETS_DIR` | `/home/luson-server/luson-secrets` |
| `LUSON_DEPLOY_BACKUP_DIR` | `/home/luson-server/luson-backups` |
| `LUSON_DEPLOY_GIT_REMOTE` | `origin` |
| `LUSON_DEPLOY_IMAGE_REPO` | `ghcr.io/luis-lanza/lusonv2` |
| `LUSON_DEPLOY_HEALTH_ATTEMPTS` | `45` |
| `LUSON_DEPLOY_HEALTH_INTERVAL` | `2` |

The defaults are what the host uses; overriding them lets the script run against a
temporary repository and directory with stand-in commands on a test `PATH`.

For an accepted SHA the script:

1. records the previous image from `deploy.env` and the previous checkout `HEAD`;
2. if the target image `ghcr.io/luis-lanza/lusonv2:<sha>` differs from the previous
   image, takes a pre-upgrade backup before touching the checkout, `deploy.env` or the
   unit: with working directory `/home/luson-server/luson`,
   `COMPOSE_ENV_FILES=/home/luson-server/luson-secrets/luson.env,/home/luson-server/luson-secrets/deploy.env`
   and `./scripts/backup-database.sh --output /home/luson-server/luson-backups`, using
   the version that is currently running and forwarding the printed path and SHA-256
   to the log; if the backup fails, exits `1` without changing anything;
3. if the checkout `HEAD` is not `<sha>`, synchronizes it: `git fetch --prune origin`,
   then checks that `<sha>` is a commit and, when it is missing, runs
   `git fetch origin <sha>`; a failed fetch or an absent commit aborts with exit `1`
   leaving the checkout, `deploy.env` and the unit unchanged. With the commit present
   it runs `git checkout --force --detach <sha>`; if the checkout fails it aborts with
   exit `1` leaving the previous checkout. Every Compose operation uses
   `-f /home/luson-server/luson/compose.yaml` from that commit;
4. in `deploy` only, pulls the target image (`docker pull ghcr.io/luis-lanza/lusonv2:<sha>`)
   before changing `deploy.env`; a failed pull restores the previous checkout and exits
   `1` without changing `deploy.env`. `deploy-stream` skips this step because the image
   is already local;
5. writes `deploy.env` atomically with mode `0600` and
   `LUSON_IMAGE=ghcr.io/luis-lanza/lusonv2:<sha>`;
6. restarts the unit with `sudo /usr/bin/systemctl restart luson.service`;
7. polls the application healthcheck (`/usr/local/bin/server healthcheck` inside the
   `app` container) up to `45` times, `2` seconds apart, within the startup budget;
8. if the new version does not become healthy, restores the previous image in
   `deploy.env`, pulls that image, restores the previous checkout `HEAD`, restarts the
   unit again and exits `1`.

Redeploying the SHA that is already deployed is idempotent. When `deploy.env` already
names that image and the checkout is already at that commit, it is a no-op that exits
`0` with no backup, no pull, no restart and no rewrite of `deploy.env` (with
`deploy-stream`, the image stream is still consumed before the no-op exit). When the
checkout is not at that commit (for example the server's checkout lagging behind the
image), it synchronizes the checkout and restarts with the healthcheck, without a
backup.

A deployment that leaves the new version healthy exits `0`; any refusal, failed backup,
failed fetch or checkout, failed pull, failed healthcheck or failed rollback exits
non-zero. The script writes no secret to command arguments, the environment or its
output.

## Host authorization

The deployment key is authorized only for the forced command, with forwarding and a
shell disabled:

```text
restrict,command="/usr/local/bin/luson-deploy" ssh-ed25519 <deployment public key> deploy@lusonv2
```

The matching private key stays on the operator laptop; it is used for deploying only,
never for cloning or pushing the repository (the server's checkout uses the separate
read-only deploy key `~/.ssh/luson_deploy`).

The server's public host key is pinned out of band for the default SSH port:
`100.87.2.50 ssh-ed25519 AAAA...`.

The single sudoers line, in `/etc/sudoers.d/luson-deploy` (mode `0440`, checked with
`visudo -cf`), is exactly:

```text
luson-server ALL=(root) NOPASSWD: /usr/bin/systemctl restart luson.service
```

No other privilege is granted to the deployment account.

## GitHub Actions image publishing

`.github/workflows/deploy.yml` publishes the production image. It runs **only on
`master`**, and only after the repository's existing `verify` workflow finishes
successfully for a push (`workflow_run`, because `verify.yml` is not a reusable
workflow). It checks out `github.event.workflow_run.head_sha`, so the image is built
from the exact commit that was verified rather than from a branch tip that may have
moved.

The job runs with `contents: read`, `packages: write` and `timeout-minutes: 30`, and:

1. checks out the verified commit;
2. logs in to GHCR with the workflow token (`GITHUB_TOKEN`);
3. sets up buildx;
4. builds the image and pushes it with `docker/build-push-action` to
   `ghcr.io/luis-lanza/lusonv2:${{ github.event.workflow_run.head_sha }}`.

The job does **not** deploy: publishing the image to GHCR is all GitHub Actions does.
There is no separate manual GitHub Actions workflow; production deploys always run
from the operator laptop.

## Manual production deploy from the laptop

The production path is:

**merge to `master` → `verify` → `deploy.yml` publishes the image in GHCR → a person
with the laptop runs `sh deploy/deploy-from-laptop.sh <sha>`.**

Prerequisites on the laptop:

- `docker login ghcr.io` with a GitHub token that has the `read:packages` scope, so the
  laptop can pull the published image from GHCR;
- SSH access to `luson-server@100.87.2.50` through the tailnet with a key authorized for
  the forced command above.

`sh deploy/deploy-from-laptop.sh <sha>` takes a full 40-character lowercase hexadecimal
commit SHA whose image is already published in GHCR for that commit. The script pulls
`ghcr.io/luis-lanza/lusonv2:<sha>` on the laptop and streams it with
`docker save "$IMAGE" | gzip -1` over SSH to `luson-server@100.87.2.50`, where the
server's `deploy-stream <sha>` subcommand loads it (`docker load`) and then performs the
deployment: pre-upgrade backup, checkout synchronization to `<sha>`, atomic `deploy.env`
written with mode `0600`, restart of `luson.service`, and healthcheck with automatic
rollback if the new version does not become healthy. `LUSON_IMAGE_REPO` overrides the
image repository and `LUSON_DEPLOY_HOST` overrides the SSH host when testing the script
with stand-in commands.

`deploy <sha>` remains the alternative that asks the server to pull the image itself
from GHCR; it is slow (~20 KB/s from the server) and goes through the same forced
command and health gate. `deploy-stream <sha>` is the subcommand the laptop script
invokes, reading the image archive from stdin.

## Checking the running version and health

To see which image and commit are running on the server, inspect `deploy.env` for
`LUSON_IMAGE` in `/home/luson-server/luson-secrets/deploy.env` (the immutable image tag
of the deployed commit) and the checkout HEAD:

```sh
grep '^LUSON_IMAGE=' /home/luson-server/luson-secrets/deploy.env
git -C /home/luson-server/luson rev-parse HEAD
```

Both should name the same commit SHA. To confirm health, check the containers with
`docker ps` (the `app` and `db` containers should be up and healthy) and the HTTPS
origin, which should answer with HTTPS 200:

```sh
docker ps
curl -fsS -o /dev/null -w '%{http_code}\n' https://luson-server.taildc0df1.ts.net/
```

## Rollback

A failed healthcheck is rolled back automatically by `/usr/local/bin/luson-deploy`. To
go back to a commit that was healthy before, **deploy the previous SHA**: from the
laptop run `sh deploy/deploy-from-laptop.sh <previous-sha>` (the image of a previously
deployed commit is already in GHCR), or from an authorized tailnet machine run
`ssh luson-server@100.87.2.50 deploy <previous-sha>` (slow, ~20 KB/s), which goes
through the same forced command and health gate. Redeploying a previous SHA also
switches the checkout back to that commit, so Compose runs that commit's `compose.yaml`
again.

If the newer image applied a migration, an older image refuses to start against that
database: restore the pre-upgrade backup taken automatically by the deploy before the
upgrade (or a daily timer backup from before the upgrade, if it covers the version to
return to) and then deploy the image built from the same commit as that backup, exactly
as [the downgrade rule and backup procedure](local-deployment.md#backup-and-restore)
state. That is why the deploy takes a backup with the running version before every
upgrade that changes the image.

## Backup and its schedule

Backups use the documented command from the repository's `scripts/`, acting on the
`db` service of `compose.yaml` with the deployment's configuration:

```sh
cd /home/luson-server/luson
set -a
. /home/luson-server/luson-secrets/luson.env
. /home/luson-server/luson-secrets/deploy.env
set +a
./scripts/backup-database.sh --output /home/luson-server/luson-backups
```

The output directory is outside the repository and mode `0700`. The command never
deletes or rotates anything; a systemd timer (or cron entry) runs it daily, for example
at 07:30 UTC (03:30 in La Paz), and keeps the rotation policy in
[the local deployment guide](local-deployment.md#retention-the-operators-policy-never-a-default-action):
the two most recent backups on the host, at least one copy off the host, and deletion of
dumps older than the chosen window only after verifying that the newest one restores.
`/usr/local/bin/luson-deploy` takes a pre-upgrade backup automatically whenever it
switches images (see its step list above); the daily timer and the manual command remain
available for backups taken outside a deployment.

## First installation

The production database starts empty and is installed by the importer that ships in the
same image, built from the same commit, with the first administrator username `admin`:

```sh
cd /home/luson-server/luson
set -a
. /home/luson-server/luson-secrets/luson.env
. /home/luson-server/luson-secrets/deploy.env
set +a
docker compose up -d db
docker compose run --rm --no-deps --entrypoint /usr/local/bin/importer \
  -v /home/luson-server/luson-secrets/admin_password:/run/secrets/admin_password:ro \
  -e LUSON_ADMIN_USERNAME=admin \
  -e LUSON_ADMIN_PASSWORD_FILE=/run/secrets/admin_password \
  app
docker compose up -d app
```

The application role `luson_app` is created once before this run; the DSN stays in its
private `database_url` file and the administrator password stays in the private
`admin_password` file (both mode `0600`, readable by uid `1000`). The importer creates
the seven places, the catalog, the zero balances, the first administrator `admin` (whose
password must be changed at first login), the six branch accounts and the commission
settings in one transaction, and refuses a second run by name. The full procedure and
every refusal are in [first installation](first-installation.md).
