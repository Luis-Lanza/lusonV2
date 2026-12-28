#!/bin/sh
# Manual production deploy from the laptop. Pulls the image into the local
# Docker daemon and streams it over SSH to the server's forced command,
# which loads it with "deploy-stream" and runs backup, checkout, deploy.env,
# restart and healthcheck with rollback.
set -u

usage() {
  echo "usage: deploy-from-laptop.sh <40 lowercase hex sha>" >&2
  exit 2
}

if [ "$#" -ne 1 ]; then
  usage
fi

SHA=$1
if [ "${#SHA}" -ne 40 ]; then
  usage
fi
case "$SHA" in
  *[!0-9a-f]*)
    usage
    ;;
esac

IMAGE_REPO=${LUSON_IMAGE_REPO:-ghcr.io/luis-lanza/lusonv2}
DEPLOY_HOST=${LUSON_DEPLOY_HOST:-luson-server@100.87.2.50}
IMAGE=$IMAGE_REPO:$SHA

if ! docker pull "$IMAGE"; then
  echo "deploy-from-laptop: pull failed" >&2
  exit 1
fi

docker save "$IMAGE" | gzip -1 | ssh "$DEPLOY_HOST" "env SSH_ORIGINAL_COMMAND='deploy-stream $SHA' /usr/local/bin/luson-deploy"
rc=$?
if [ "$rc" -ne 0 ]; then
  echo "deploy-from-laptop: deploy on server failed" >&2
  exit 1
fi
exit 0
