#!/bin/sh
# Canonical source of /usr/local/bin/luson-deploy, the forced command for the
# GitHub Actions production deploy. Accepts exactly "deploy <40 lowercase hex>"
# or "deploy-stream <40 lowercase hex>" (the latter loads the image from stdin).
set -eu

REPO=${LUSON_DEPLOY_REPO:-/home/luson-server/luson}
SECRETS_DIR=${LUSON_DEPLOY_SECRETS_DIR:-/home/luson-server/luson-secrets}
BACKUP_DIR=${LUSON_DEPLOY_BACKUP_DIR:-/home/luson-server/luson-backups}
GIT_REMOTE=${LUSON_DEPLOY_GIT_REMOTE:-origin}
IMAGE_REPO=${LUSON_DEPLOY_IMAGE_REPO:-ghcr.io/luis-lanza/lusonv2}
HEALTH_ATTEMPTS=${LUSON_DEPLOY_HEALTH_ATTEMPTS:-45}
HEALTH_INTERVAL=${LUSON_DEPLOY_HEALTH_INTERVAL:-2}

DEPLOY_ENV=$SECRETS_DIR/deploy.env
LUSON_ENV=$SECRETS_DIR/luson.env

CMD=${SSH_ORIGINAL_COMMAND:-}
MODE=""
SHA=""
case "$CMD" in
  'deploy-stream '*)
    MODE=deploy-stream
    SHA=${CMD#deploy-stream }
    ;;
  'deploy '*)
    MODE=deploy
    SHA=${CMD#deploy }
    ;;
esac
case "$SHA" in
  ''|*[!0-9a-f]*) echo "luson-deploy: refused command" >&2; exit 2 ;;
esac
if [ "$MODE" = "" ] || [ "${#SHA}" -ne 40 ]; then
  echo "luson-deploy: refused command" >&2
  exit 2
fi

IMAGE=$IMAGE_REPO:$SHA

if [ "$MODE" = "deploy-stream" ]; then
  if ! docker load; then
    cat >/dev/null 2>&1 || true
    echo "luson-deploy: loading image failed" >&2
    exit 1
  fi
  if ! docker image inspect "$IMAGE" >/dev/null 2>&1; then
    cat >/dev/null 2>&1 || true
    echo "luson-deploy: loading image failed" >&2
    exit 1
  fi
fi

prev_image=""
if [ -f "$DEPLOY_ENV" ]; then
  prev_image=$(sed -n 's/^LUSON_IMAGE=//p' "$DEPLOY_ENV" | head -n 1)
fi

if ! prev_head=$(git -C "$REPO" rev-parse HEAD 2>/dev/null); then
  echo "luson-deploy: cannot read checkout HEAD" >&2
  exit 1
fi

compose() {
  docker compose -p luson \
    --env-file "$LUSON_ENV" \
    --env-file "$DEPLOY_ENV" \
    -f "$REPO/compose.yaml" \
    "$@"
}

write_deploy_env() {
  image=$1
  tmp=$DEPLOY_ENV.tmp.$$
  ( umask 077; printf 'LUSON_IMAGE=%s\n' "$image" > "$tmp" )
  chmod 600 "$tmp"
  mv "$tmp" "$DEPLOY_ENV"
}

checkout_changed=0
restore_checkout() {
  if [ "$checkout_changed" -eq 1 ] && [ -n "$prev_head" ]; then
    echo "luson-deploy: restoring checkout to $prev_head" >&2
    if git -C "$REPO" checkout --force --detach "$prev_head"; then
      checkout_changed=0
    fi
  fi
}

restart_unit() {
  echo "luson-deploy: restarting luson.service"
  sudo /usr/bin/systemctl restart luson.service || true
}

sync_checkout() {
  if [ "$prev_head" = "$SHA" ]; then
    return 0
  fi
  if ! git -C "$REPO" fetch --prune "$GIT_REMOTE"; then
    echo "luson-deploy: fetch failed" >&2
    exit 1
  fi
  if ! git -C "$REPO" rev-parse --verify -q "${SHA}^{commit}" >/dev/null 2>&1; then
    if ! git -C "$REPO" fetch "$GIT_REMOTE" "$SHA"; then
      echo "luson-deploy: fetch failed for $SHA" >&2
      exit 1
    fi
    if ! git -C "$REPO" rev-parse --verify -q "${SHA}^{commit}" >/dev/null 2>&1; then
      echo "luson-deploy: commit $SHA not found" >&2
      exit 1
    fi
  fi
  if ! git -C "$REPO" checkout --force --detach "$SHA"; then
    echo "luson-deploy: checkout $SHA failed" >&2
    if [ -n "$prev_head" ]; then
      git -C "$REPO" checkout --force --detach "$prev_head" >/dev/null 2>&1 || true
    fi
    exit 1
  fi
  checkout_changed=1
}

backup_before_upgrade() {
  echo "luson-deploy: backing up database"
  if ! ( cd "$REPO" &&
    COMPOSE_ENV_FILES="$LUSON_ENV,$DEPLOY_ENV" \
      ./scripts/backup-database.sh --output "$BACKUP_DIR" ); then
    echo "luson-deploy: backup failed" >&2
    exit 1
  fi
}

same_image=0
if [ "$IMAGE" = "$prev_image" ]; then
  same_image=1
fi

if [ "$same_image" -eq 1 ] && [ "$prev_head" = "$SHA" ]; then
  echo "luson-deploy: healthy $IMAGE"
  exit 0
fi

if [ "$same_image" -eq 0 ]; then
  backup_before_upgrade
fi

sync_checkout

if [ "$same_image" -eq 0 ]; then
  if [ "$MODE" = "deploy" ]; then
    echo "luson-deploy: pulling $IMAGE"
    if ! docker pull "$IMAGE"; then
      echo "luson-deploy: pull failed" >&2
      restore_checkout
      exit 1
    fi
  fi
  if ! write_deploy_env "$IMAGE"; then
    echo "luson-deploy: writing deploy.env failed" >&2
    restore_checkout
    exit 1
  fi
fi

restart_unit

i=0
while [ "$i" -lt "$HEALTH_ATTEMPTS" ]; do
  if compose exec -T app /usr/local/bin/server healthcheck >/dev/null 2>&1; then
    echo "luson-deploy: healthy $IMAGE"
    exit 0
  fi
  i=$((i + 1))
  if [ "$i" -lt "$HEALTH_ATTEMPTS" ]; then
    sleep "$HEALTH_INTERVAL"
  fi
done

echo "luson-deploy: health check failed for $IMAGE" >&2
compose logs --tail 20 app >&2 || true

if [ -n "$prev_image" ] && [ "$prev_image" != "$IMAGE" ]; then
  echo "luson-deploy: rolling back to $prev_image" >&2
  write_deploy_env "$prev_image" || true
  docker pull "$prev_image" || true
fi
restore_checkout
restart_unit
exit 1
