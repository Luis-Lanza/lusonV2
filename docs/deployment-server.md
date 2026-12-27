# Production server deployment — `luson-server`

This page documents the real deployment of the company's system on the Debian host
`luson-server`: reachable **only** through the Tailscale tailnet `taildc0df1.ts.net`,
with the image built by GitHub Actions and published to GHCR, and the deployment
triggered over SSH from Actions. The local trial stays exactly as
[the local deployment guide](local-deployment.md) describes it.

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

The server runs Docker 29.10.2 with Compose v5.8.1 and Tailscale 1.106.6. There is no
Coolify and no image build on the server: the host has 1.9 GiB of RAM and a Celeron, so
GitHub Actions builds the complete image (web bundle plus the four Go binaries) and
publishes it to GHCR. The server only runs an immutable tag with the `compose.yaml` of
the deployed commit; `/usr/local/bin/luson-deploy` keeps the checkout at that commit.
The workflows pull the image on the GitHub runner and stream it to the server, because
the server's outbound connection to GHCR is ~20 KB/s while the runner reaches GHCR
quickly.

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

`/usr/local/bin/luson-deploy` is the forced command of the CI key in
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
because the image is already in the local daemon. It is what the workflows use: the
server's outbound path to GHCR is ~20 KB/s, so a 33 MB `docker pull` on the host does
not fit in the workflow timeout, while the runner reaches GHCR quickly and sends the
image over the tailnet SSH tunnel.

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

The CI key is authorized only for the forced command, with forwarding and a shell
disabled:

```text
restrict,command="/usr/local/bin/luson-deploy" ssh-ed25519 <CI public key> ci-deploy@lusonv2
```

The matching private key is the GitHub secret `SSH_PRIVATE_KEY`; it is used for
deploying only, never for cloning or pushing the repository (the server's checkout uses
the separate read-only deploy key `~/.ssh/luson_deploy`).

The single sudoers line, in `/etc/sudoers.d/luson-deploy` (mode `0440`, checked with
`visudo -cf`), is exactly:

```text
luson-server ALL=(root) NOPASSWD: /usr/bin/systemctl restart luson.service
```

No other privilege is granted to the deployment account.

## GitHub Actions deployment

`.github/workflows/deploy.yml` drives the whole path. It runs **only on `master`**, and
only after the repository's existing `verify` workflow finishes successfully for a push
(`workflow_run`, because `verify.yml` is not a reusable workflow). It checks out
`github.event.workflow_run.head_sha`, so the image is built from the exact commit that
was verified rather than from a branch tip that may have moved.

The job:

1. builds the image from that commit and pushes it with `docker/build-push-action` to
   `ghcr.io/luis-lanza/lusonv2:${{ github.event.workflow_run.head_sha }}` using the
   workflow token (`contents: read`, `packages: write` in the workflow permissions);
2. joins the tailnet with `tailscale/github-action@v3` and the OAuth client
   (`TS_OAUTH_CLIENT_ID` / `TS_OAUTH_CLIENT_SECRET`), tagged `tag:ci` — a short-lived
   identity, not a 90-day auth key;
3. pulls the image into the runner's own daemon
   (`docker pull "ghcr.io/luis-lanza/lusonv2:<full 40-char push SHA>"`), because the
   server's outbound path to GHCR is ~20 KB/s while the runner reaches GHCR quickly;
4. writes the private key and the pinned `known_hosts` from the secrets to a private
   temporary directory, and runs over SSH as `luson-server@${{ secrets.SERVER_IP }}`
   with `IdentitiesOnly=yes`, `BatchMode=yes`, `ConnectTimeout=30`,
   `StrictHostKeyChecking=yes` and `UserKnownHostsFile` pointing at that file
   (`StrictHostKeyChecking=no` is never used), streaming the saved image with
   `docker save "$IMAGE" | gzip -1 | ssh ... deploy-stream <full 40-char push SHA>`
   under `set -euo pipefail`; the forced command on the server loads the image and
   deploys that SHA;
5. fails the job with `::error::the deploy command on luson-server failed` on any
   non-zero exit from the pipe or SSH.

A `concurrency` group (`deploy-luson-server`, `cancel-in-progress: false`) shared with
the manual workflow makes two deploys wait instead of overlapping and never cancels a
deploy in flight. No other secret is hardcoded in the workflow.

The repository secrets to load (for example with `gh secret set`, never in the
repository) are:

| Secret | Value |
| --- | --- |
| `TS_OAUTH_CLIENT_ID` | Tailscale OAuth client id with permission to tag `tag:ci` |
| `TS_OAUTH_CLIENT_SECRET` | Matching OAuth client secret |
| `SSH_PRIVATE_KEY` | Private key matching the `authorized_keys` line above |
| `SSH_KNOWN_HOSTS` | Pinned public host key line of the server for the default SSH port, verified out of band: `100.87.2.50 ssh-ed25519 AAAA...` |
| `SERVER_IP` | `100.87.2.50` |

## Manual deployment workflow

`.github/workflows/deploy-manual.yml` is the on-demand workflow for redeploying or
rebuilding a specific commit without a new push to `master`. It is triggered with
`workflow_dispatch` and takes two inputs:

| Input | Type | Default | Meaning |
| --- | --- | --- | --- |
| `sha` | required string | — | Full 40-character lowercase hexadecimal commit SHA to deploy |
| `build` | boolean | `false` | Whether to build and publish the image for that SHA before deploying |

A `sha` that is not 40 lowercase hexadecimal characters fails with an `::error::`
message before anything else runs.

With `build=false` the workflow logs in to GHCR with `GITHUB_TOKEN` and verifies that
`ghcr.io/luis-lanza/lusonv2:<sha>` exists (`docker buildx imagetools inspect`); if it is
missing, the workflow fails with a message that names `build=true`. Use `build=false`
to redeploy an existing verified image: retrying a deployment that failed, or rolling
back to a previously deployed SHA.

With `build=true` the workflow checks out that SHA, builds the image from it and
publishes it under the same tag. Use `build=true` when the image for that SHA is not in
GHCR yet or needs to be rebuilt from the commit.

In both cases, after the image exists in GHCR (verified by `build=false` or built and
pushed by `build=true`), the workflow joins the tailnet with the OAuth client (tagged
`tag:ci`), pulls the image into the runner's daemon and streams it over SSH as
`luson-server@${{ secrets.SERVER_IP }}` with `StrictHostKeyChecking=yes` and the same
repository secrets as `deploy.yml`, executing exactly the forced command
`deploy-stream <sha>` with `docker save "$IMAGE" | gzip -1` under
`set -euo pipefail`. The server's outbound path to GHCR is ~20 KB/s, so streaming the
image from the runner avoids the server pull; a failed pipe or SSH exit prints
`::error::the deploy command on luson-server failed` and fails the job. It requests
`contents: read` and `packages: write`. Its `concurrency` group is
`deploy-luson-server` with `cancel-in-progress: false`, the same group `deploy.yml`
uses, so a manual deployment and an automatic one wait for each other rather than
overlapping.

## Rollback

A failed healthcheck is rolled back automatically by `/usr/local/bin/luson-deploy`. To
go back to a commit that was healthy before, **deploy the previous SHA**: run the manual
workflow `.github/workflows/deploy-manual.yml` with that `sha` and `build=false` (the
image of a previously deployed commit is already in GHCR), or from an authorized
tailnet machine run `ssh luson-server@100.87.2.50 deploy <previous-sha>`, which goes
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
