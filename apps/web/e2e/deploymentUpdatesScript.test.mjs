// Behavior coverage for the versioned server deploy script
// (odd/tasks/deployment-updates.md, T1, S1-S2 and S4). It runs the real
// deploy/luson-deploy.sh through /bin/sh with fake git, docker, sudo and sleep
// executables first in PATH, and every path redirected to a fresh temporary
// directory through the S4 environment overrides. It never touches
// /home/luson-server or runs real docker, git or systemctl.

import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoTestsRoot = path.resolve(here, '..', '..', '..');
const scriptPath = path.join(repoTestsRoot, 'deploy', 'luson-deploy.sh');

const PREV_SHA = '1111111111111111111111111111111111111111';
const NEXT_SHA = '2222222222222222222222222222222222222222';
const IMAGE_REPO = 'ghcr.io/luis-lanza/lusonv2';
const PREV_IMAGE = `${IMAGE_REPO}:${PREV_SHA}`;
const NEXT_IMAGE = `${IMAGE_REPO}:${NEXT_SHA}`;

function writeScript(file, content) {
  writeFileSync(file, content, { mode: 0o755 });
  chmodSync(file, 0o755);
}

const fakeGit = `#!/bin/sh
log="$FAKE_LOG"
{
  printf 'git'
  for a in "$@"; do printf ' %s' "$a"; done
  printf '\\n'
} >> "$log"
if [ "$1" = "-C" ]; then shift 2; fi
cmd="$1"
shift
case "$cmd" in
  rev-parse)
    if [ "$1" = "HEAD" ]; then
      if [ "\${FAKE_GIT_FAIL_HEAD:-0}" = "1" ]; then exit 1; fi
      cat "$FAKE_GIT_HEAD"
      exit 0
    fi
    ref=""
    for a in "$@"; do
      case "$a" in
        --verify|-q) ;;
        *) ref="$a" ;;
      esac
    done
    case "$ref" in
      *"^{commit}") commit=\${ref%"^{commit}"} ;;
      *) commit="$ref" ;;
    esac
    if grep -qxF "$commit" "$FAKE_GIT_COMMITS"; then
      exit 0
    fi
    exit 1
    ;;
  fetch)
    if [ "\${1:-}" = "--prune" ]; then
      if [ "\${FAKE_GIT_FAIL_FETCH:-0}" = "1" ]; then
        echo "fatal: fetch failed" >&2
        exit 1
      fi
      exit 0
    fi
    sha="$2"
    if [ "\${FAKE_GIT_FAIL_FETCH_SHA:-0}" = "1" ]; then
      echo "fatal: fetch sha failed" >&2
      exit 1
    fi
    if [ "\${FAKE_GIT_FETCH_ADDS_COMMIT:-0}" = "1" ]; then
      printf '%s\\n' "$sha" >> "$FAKE_GIT_COMMITS"
    fi
    exit 0
    ;;
  checkout)
    target=""
    for a in "$@"; do target="$a"; done
    if [ "$target" = "\${FAKE_GIT_FAIL_CHECKOUT:-}" ]; then
      echo "fatal: checkout failed" >&2
      exit 1
    fi
    printf '%s\\n' "$target" > "$FAKE_GIT_HEAD"
    exit 0
    ;;
  *)
    echo "fake git: unsupported $cmd" >&2
    exit 90
    ;;
esac
`;

const fakeDocker = `#!/bin/sh
log="$FAKE_LOG"
{
  printf 'docker'
  for a in "$@"; do printf ' %s' "$a"; done
  printf '\\n'
} >> "$log"
if [ "$1" = "pull" ]; then
  image="$2"
  if [ -f "$FAKE_DEPLOY_ENV" ]; then
    saw=$(tr -d '\\n' < "$FAKE_DEPLOY_ENV")
  else
    saw="<absent>"
  fi
  printf 'pull-saw:%s\\n' "$saw" >> "$log"
  if [ -n "\${FAKE_DOCKER_FAIL_PULL:-}" ] && [ "$image" = "$FAKE_DOCKER_FAIL_PULL" ]; then
    echo "docker: pull failed $image" >&2
    exit 1
  fi
  echo "fake-docker: pulled $image"
  exit 0
fi
if [ "$1" = "load" ]; then
  payload=$(cat)
  printf 'load-stdin:%s\\n' "$payload" >> "$log"
  if [ "\${FAKE_DOCKER_FAIL_LOAD:-0}" = "1" ]; then
    echo "docker: load failed" >&2
    exit 1
  fi
  exit 0
fi
if [ "$1" = "image" ] && [ "$2" = "inspect" ]; then
  image="$3"
  if [ -n "\${FAKE_DOCKER_MISSING_IMAGE:-}" ] && [ "$image" = "$FAKE_DOCKER_MISSING_IMAGE" ]; then
    echo "docker: no such image: $image" >&2
    exit 1
  fi
  echo '[{}]'
  exit 0
fi
if [ "$1" = "compose" ]; then
  all="$*"
  case " $all " in
    *" healthcheck "*)
      printf 'healthcheck\\n' >> "$log"
      if [ "\${FAKE_DOCKER_HEALTH:-healthy}" = "fail" ]; then
        exit 1
      fi
      exit 0
      ;;
    *" logs "*)
      echo "fake-docker: app logs" >&2
      exit 0
      ;;
  esac
  exit 0
fi
echo "fake-docker: unsupported $1" >&2
exit 90
`;

const fakeSudo = `#!/bin/sh
{
  printf 'sudo'
  for a in "$@"; do printf ' %s' "$a"; done
  printf '\\n'
} >> "$FAKE_LOG"
exit 0
`;

const fakeSleep = `#!/bin/sh
printf 'sleep %s\\n' "$1" >> "$FAKE_LOG"
exit 0
`;

const backupScript = `#!/bin/sh
deploy_content="<absent>"
if [ -f "$FAKE_DEPLOY_ENV" ]; then
  deploy_content=$(tr -d '\\n' < "$FAKE_DEPLOY_ENV")
fi
head_content="<absent>"
if [ -f "$FAKE_GIT_HEAD" ]; then
  head_content=$(cat "$FAKE_GIT_HEAD")
fi
{
  printf 'backup'
  for a in "$@"; do printf ' %s' "$a"; done
  printf ' cwd=%s COMPOSE_ENV_FILES=%s deploy_env=%s head=%s\\n' "$PWD" "\${COMPOSE_ENV_FILES:-}" "$deploy_content" "$head_content"
} >> "$FAKE_LOG"
if [ "\${FAKE_BACKUP_FAIL:-0}" = "1" ]; then
  echo "backup: failed to dump" >&2
  exit 1
fi
printf 'backup: %s/luson-test.dump sha256: abc123def456\\n' "$2"
`;

function createFixture(options = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'luson-deploy-test-'));
  const bin = path.join(root, 'bin');
  const repo = path.join(root, 'repo');
  const secrets = path.join(root, 'secrets');
  const backups = path.join(root, 'backups');
  const state = path.join(root, 'state');
  const log = path.join(root, 'events.log');

  for (const dir of [bin, path.join(repo, 'scripts'), secrets, backups, state]) {
    mkdirSync(dir, { recursive: true });
  }
  writeScript(path.join(bin, 'git'), fakeGit);
  writeScript(path.join(bin, 'docker'), fakeDocker);
  writeScript(path.join(bin, 'sudo'), fakeSudo);
  writeScript(path.join(bin, 'sleep'), fakeSleep);
  writeScript(path.join(repo, 'scripts', 'backup-database.sh'), backupScript);
  writeFileSync(path.join(repo, 'compose.yaml'), 'services: {}\n');
  writeFileSync(path.join(secrets, 'luson.env'), 'LUSON_PROFILE=production\n');

  const deployEnv = path.join(secrets, 'deploy.env');
  if (options.prevImage) {
    writeFileSync(deployEnv, `LUSON_IMAGE=${options.prevImage}\n`);
    chmodSync(deployEnv, options.deployEnvMode ?? 0o600);
  }

  writeFileSync(path.join(state, 'head'), `${options.head}\n`);
  const commits = options.commits ?? [];
  writeFileSync(
    path.join(state, 'commits'),
    commits.length ? `${commits.join('\n')}\n` : '',
  );
  writeFileSync(log, '');

  return { root, bin, repo, secrets, backups, state, log, deployEnv };
}

function runDeploy(fixture, command, envOverrides = {}, input = '') {
  const env = {
    PATH: `${fixture.bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: fixture.root,
    LC_ALL: 'C',
    SSH_ORIGINAL_COMMAND: command,
    LUSON_DEPLOY_REPO: fixture.repo,
    LUSON_DEPLOY_SECRETS_DIR: fixture.secrets,
    LUSON_DEPLOY_BACKUP_DIR: fixture.backups,
    LUSON_DEPLOY_GIT_REMOTE: 'origin',
    LUSON_DEPLOY_IMAGE_REPO: IMAGE_REPO,
    LUSON_DEPLOY_HEALTH_ATTEMPTS: '2',
    LUSON_DEPLOY_HEALTH_INTERVAL: '5',
    FAKE_LOG: fixture.log,
    FAKE_DEPLOY_ENV: fixture.deployEnv,
    FAKE_GIT_HEAD: path.join(fixture.state, 'head'),
    FAKE_GIT_COMMITS: path.join(fixture.state, 'commits'),
    ...envOverrides,
  };
  return spawnSync('/bin/sh', [scriptPath], {
    env,
    encoding: 'utf8',
    timeout: 20000,
    input,
  });
}

function events(fixture) {
  return readFileSync(fixture.log, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0);
}

function eventIndex(list, predicate, label) {
  const index = list.findIndex(predicate);
  assert.notEqual(index, -1, `missing event: ${label}\n${list.join('\n')}`);
  return index;
}

function assertLine(text, line) {
  const lines = text.split('\n');
  assert.ok(
    lines.includes(line),
    `missing line ${JSON.stringify(line)} in:\n${text}`,
  );
}

function currentHead(fixture) {
  return readFileSync(path.join(fixture.state, 'head'), 'utf8').trim();
}

function snapshotDeployEnv(fixture) {
  const stats = statSync(fixture.deployEnv);
  return {
    content: readFileSync(fixture.deployEnv, 'utf8'),
    mode: stats.mode & 0o777,
    ino: stats.ino,
    mtimeMs: stats.mtimeMs,
  };
}

function assertDeployEnvUntouched(fixture, before) {
  const after = snapshotDeployEnv(fixture);
  assert.equal(after.content, before.content);
  assert.equal(after.mode, before.mode);
  assert.equal(after.ino, before.ino);
  assert.equal(after.mtimeMs, before.mtimeMs);
}

test('S1 refuses every command that is not exactly deploy <40 lowercase hex> without touching anything', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const refused = [
    '',
    'deploy',
    'deploy ',
    `deploy ${'A'.repeat(40)}`,
    `deploy ${'g'.repeat(40)}`,
    `deploy ${'1'.repeat(39)}`,
    `deploy ${'1'.repeat(41)}`,
    `deploy ${NEXT_SHA} extra`,
    `status ${NEXT_SHA}`,
    `deploy  ${NEXT_SHA}`,
  ];

  for (const command of refused) {
    const result = runDeploy(fixture, command);
    assert.equal(result.status, 2, `${JSON.stringify(command)}: ${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'luson-deploy: refused command\n');
  }

  assert.deepEqual(events(fixture), []);
  assert.equal(currentHead(fixture), PREV_SHA);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
});

test('S1 aborts exit 1 when the checkout fetch fails, leaving checkout, deploy.env and unit untouched', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, {
    FAKE_GIT_FAIL_FETCH: '1',
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /^luson-deploy: fetch failed$/m);
  assert.equal(currentHead(fixture), PREV_SHA);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  const log = events(fixture);
  assert.ok(log.some((line) => line.includes('fetch --prune origin')));
  assert.ok(!log.some((line) => line.includes(' checkout ')));
  assert.ok(!log.some((line) => line.startsWith('docker ')));
  assert.ok(!log.some((line) => line.startsWith('sudo ')));
});

test('S1 aborts exit 1 when the commit is missing after fetching it by sha, leaving state unchanged', (t) => {
  const variants = [
    { env: {}, expected: /^luson-deploy: commit .* not found$/m },
    {
      env: { FAKE_GIT_FAIL_FETCH_SHA: '1' },
      expected: /^luson-deploy: fetch failed for /m,
    },
  ];

  for (const variant of variants) {
    const fixture = createFixture({
      head: PREV_SHA,
      prevImage: PREV_IMAGE,
      commits: [],
    });
    try {
      const deployEnvBefore = snapshotDeployEnv(fixture);
      const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, variant.env);
      assert.equal(result.status, 1);
      assert.match(result.stderr, variant.expected);
      assert.equal(currentHead(fixture), PREV_SHA);
      assertDeployEnvUntouched(fixture, deployEnvBefore);
      const log = events(fixture);
      assert.ok(log.some((line) => line.includes('fetch --prune origin')));
      assert.ok(!log.some((line) => line.includes(' checkout ')));
      assert.ok(!log.some((line) => line.startsWith('docker ')));
      assert.ok(!log.some((line) => line.startsWith('sudo ')));
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  }
});

test('S1 aborts exit 1 when checkout fails, leaving the previous checkout and deploy.env', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, {
    FAKE_GIT_FAIL_CHECKOUT: NEXT_SHA,
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /^luson-deploy: checkout .* failed$/m);
  assert.equal(currentHead(fixture), PREV_SHA);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  const log = events(fixture);
  assert.ok(log.includes(`git -C ${fixture.repo} checkout --force --detach ${NEXT_SHA}`));
  assert.ok(!log.some((line) => line.startsWith('docker ')));
  assert.ok(!log.some((line) => line.startsWith('sudo ')));
});

test('S2 backup failure aborts exit 1 before touching checkout, deploy.env or unit', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, {
    FAKE_BACKUP_FAIL: '1',
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /^backup: failed to dump$/m);
  assert.match(result.stderr, /^luson-deploy: backup failed$/m);
  assert.equal(currentHead(fixture), PREV_SHA);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  const log = events(fixture);
  const backupLine = log.find((line) => line.startsWith(`backup --output ${fixture.backups} `));
  assert.ok(backupLine, `missing backup event:\n${log.join('\n')}`);
  assert.match(backupLine, new RegExp(` cwd=${fixture.repo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} `));
  assert.ok(
    backupLine.includes(
      `COMPOSE_ENV_FILES=${fixture.secrets}/luson.env,${fixture.deployEnv}`,
    ),
  );
  assert.ok(backupLine.includes(`deploy_env=LUSON_IMAGE=${PREV_IMAGE}`));
  assert.ok(backupLine.includes(`head=${PREV_SHA}`));
  assert.ok(!log.some((line) => line.includes(' fetch ')));
  assert.ok(!log.some((line) => line.includes(' checkout ')));
  assert.ok(!log.some((line) => line.startsWith('docker ')));
  assert.ok(!log.some((line) => line.startsWith('sudo ')));
});

test('S1-S2-S4 forward deploy backs up, syncs checkout, pulls before writing deploy.env, restarts and reports healthy', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    deployEnvMode: 0o644,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assertLine(result.stdout, `luson-deploy: pulling ${NEXT_IMAGE}`);
  assertLine(result.stdout, 'luson-deploy: restarting luson.service');
  assertLine(result.stdout, `luson-deploy: healthy ${NEXT_IMAGE}`);
  assert.ok(result.stdout.includes(`${fixture.backups}/luson-test.dump`));
  assert.ok(result.stdout.includes('sha256: abc123def456'));

  const log = events(fixture);
  const backupIndex = eventIndex(
    log,
    (line) => line.startsWith(`backup --output ${fixture.backups} `),
    'backup invocation',
  );
  const backupLine = log[backupIndex];
  assert.ok(backupLine.includes(` cwd=${fixture.repo} `));
  assert.ok(
    backupLine.includes(
      `COMPOSE_ENV_FILES=${fixture.secrets}/luson.env,${fixture.deployEnv}`,
    ),
  );
  assert.ok(backupLine.includes(`deploy_env=LUSON_IMAGE=${PREV_IMAGE}`));
  assert.ok(backupLine.includes(`head=${PREV_SHA}`));

  const fetchIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} fetch --prune origin`,
    'prune fetch',
  );
  const verifyIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} rev-parse --verify -q ${NEXT_SHA}^{commit}`,
    'commit verification',
  );
  const checkoutIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} checkout --force --detach ${NEXT_SHA}`,
    'checkout',
  );
  const pullIndex = eventIndex(
    log,
    (line) => line === `docker pull ${NEXT_IMAGE}`,
    'image pull',
  );
  const pullSawIndex = eventIndex(
    log,
    (line) => line === `pull-saw:LUSON_IMAGE=${PREV_IMAGE}`,
    'deploy.env seen at pull time',
  );
  const sudoIndex = eventIndex(
    log,
    (line) => line === 'sudo /usr/bin/systemctl restart luson.service',
    'systemd restart',
  );
  const healthIndex = eventIndex(
    log,
    (line) =>
      line ===
      `docker compose -p luson --env-file ${fixture.secrets}/luson.env --env-file ${fixture.deployEnv} -f ${fixture.repo}/compose.yaml exec -T app /usr/local/bin/server healthcheck`,
    'healthcheck',
  );

  assert.ok(backupIndex < fetchIndex, 'backup must happen before the checkout fetch');
  assert.ok(backupIndex < checkoutIndex, 'backup must happen before checkout');
  assert.ok(backupIndex < pullIndex, 'backup must happen before pull');
  assert.ok(fetchIndex < verifyIndex);
  assert.ok(verifyIndex < checkoutIndex);
  assert.ok(checkoutIndex < pullIndex);
  assert.ok(pullIndex < pullSawIndex);
  assert.ok(pullIndex < sudoIndex, 'pull must happen before restart');
  assert.ok(sudoIndex < healthIndex, 'restart must happen before healthcheck');
  assert.ok(!log.some((line) => line === `git -C ${fixture.repo} fetch origin ${NEXT_SHA}`));
  assert.ok(!log.some((line) => line.startsWith('sleep ')));

  assert.equal(currentHead(fixture), NEXT_SHA);
  assert.equal(
    readFileSync(fixture.deployEnv, 'utf8'),
    `LUSON_IMAGE=${NEXT_IMAGE}\n`,
  );
  assert.equal(statSync(fixture.deployEnv).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(fixture.secrets).sort(), ['deploy.env', 'luson.env']);
});

test('S1 fetches a missing commit by sha before checking it out', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, {
    FAKE_GIT_FETCH_ADDS_COMMIT: '1',
  });

  assert.equal(result.status, 0, result.stderr);
  assertLine(result.stdout, `luson-deploy: healthy ${NEXT_IMAGE}`);
  const log = events(fixture);
  const pruneIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} fetch --prune origin`,
    'prune fetch',
  );
  const shaFetchIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} fetch origin ${NEXT_SHA}`,
    'sha fetch',
  );
  const checkoutIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} checkout --force --detach ${NEXT_SHA}`,
    'checkout',
  );
  assert.ok(pruneIndex < shaFetchIndex);
  assert.ok(shaFetchIndex < checkoutIndex);
  assert.equal(currentHead(fixture), NEXT_SHA);
  assert.equal(
    readFileSync(fixture.deployEnv, 'utf8'),
    `LUSON_IMAGE=${NEXT_IMAGE}\n`,
  );
});

test('S1-S2 pull failure restores the previous checkout and leaves deploy.env unchanged', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    deployEnvMode: 0o644,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, {
    FAKE_DOCKER_FAIL_PULL: NEXT_IMAGE,
  });

  assert.equal(result.status, 1);
  assert.match(result.stderr, /^luson-deploy: pull failed$/m);
  assertLine(result.stdout, `luson-deploy: pulling ${NEXT_IMAGE}`);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  assert.equal(currentHead(fixture), PREV_SHA);

  const log = events(fixture);
  assert.ok(log.includes(`git -C ${fixture.repo} checkout --force --detach ${NEXT_SHA}`));
  assert.ok(log.includes(`git -C ${fixture.repo} checkout --force --detach ${PREV_SHA}`));
  assert.ok(!log.some((line) => line.startsWith('sudo ')));
  assert.ok(!log.some((line) => line === 'healthcheck'));
  assert.deepEqual(readdirSync(fixture.secrets).sort(), ['deploy.env', 'luson.env']);
});

test('S1-S2 healthcheck failure rolls back image and checkout, restarts, and exits 1', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, {
    FAKE_DOCKER_HEALTH: 'fail',
    LUSON_DEPLOY_HEALTH_ATTEMPTS: '2',
    LUSON_DEPLOY_HEALTH_INTERVAL: '3',
  });

  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    new RegExp(`^luson-deploy: health check failed for ${NEXT_IMAGE}$`, 'm'),
  );
  assert.match(
    result.stderr,
    new RegExp(`^luson-deploy: rolling back to ${PREV_IMAGE}$`, 'm'),
  );
  assert.match(result.stderr, /^fake-docker: app logs$/m);
  assert.ok(!result.stdout.includes(`luson-deploy: healthy ${NEXT_IMAGE}`));

  const log = events(fixture);
  const newPullIndex = eventIndex(
    log,
    (line) => line === `docker pull ${NEXT_IMAGE}`,
    'new image pull',
  );
  const firstRestartIndex = eventIndex(
    log,
    (line) => line === 'sudo /usr/bin/systemctl restart luson.service',
    'first restart',
  );
  const healthChecks = log.filter((line) => line === 'healthcheck');
  assert.equal(healthChecks.length, 2);
  assert.ok(log.includes('sleep 3'));
  const prevPullIndex = eventIndex(
    log,
    (line) => line === `docker pull ${PREV_IMAGE}`,
    'previous image pull',
  );
  const checkoutBackIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} checkout --force --detach ${PREV_SHA}`,
    'checkout restore',
  );
  const restartIndex = log.lastIndexOf('sudo /usr/bin/systemctl restart luson.service');
  assert.ok(newPullIndex < firstRestartIndex);
  assert.ok(firstRestartIndex < prevPullIndex);
  assert.ok(prevPullIndex < checkoutBackIndex);
  assert.ok(checkoutBackIndex < restartIndex);
  assert.equal(
    log.filter((line) => line === 'sudo /usr/bin/systemctl restart luson.service').length,
    2,
  );
  assert.equal(
    log.filter((line) => line === `pull-saw:LUSON_IMAGE=${PREV_IMAGE}`).length,
    2,
  );

  assert.equal(currentHead(fixture), PREV_SHA);
  assert.equal(
    readFileSync(fixture.deployEnv, 'utf8'),
    `LUSON_IMAGE=${PREV_IMAGE}\n`,
  );
  assert.equal(statSync(fixture.deployEnv).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(fixture.secrets).sort(), ['deploy.env', 'luson.env']);
});

test('S2 redeploying the same SHA with the checkout already there is a no-op exit 0', (t) => {
  const fixture = createFixture({
    head: NEXT_SHA,
    prevImage: NEXT_IMAGE,
    deployEnvMode: 0o644,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `luson-deploy: healthy ${NEXT_IMAGE}\n`);
  assert.equal(result.stderr, '');
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  assert.equal(currentHead(fixture), NEXT_SHA);
  const log = events(fixture);
  assert.deepEqual(log, [`git -C ${fixture.repo} rev-parse HEAD`]);
});

test('S2 the same image with the checkout behind syncs checkout and restarts without backup', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: NEXT_IMAGE,
    deployEnvMode: 0o644,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assertLine(result.stdout, 'luson-deploy: restarting luson.service');
  assertLine(result.stdout, `luson-deploy: healthy ${NEXT_IMAGE}`);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  assert.equal(currentHead(fixture), NEXT_SHA);

  const log = events(fixture);
  assert.ok(!log.some((line) => line.startsWith('backup ')));
  assert.ok(!log.some((line) => line.startsWith('docker pull ')));
  const fetchIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} fetch --prune origin`,
    'prune fetch',
  );
  const checkoutIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} checkout --force --detach ${NEXT_SHA}`,
    'checkout sync',
  );
  const restartIndex = eventIndex(
    log,
    (line) => line === 'sudo /usr/bin/systemctl restart luson.service',
    'systemd restart',
  );
  const healthIndex = eventIndex(
    log,
    (line) => line === 'healthcheck',
    'healthcheck result',
  );
  assert.ok(fetchIndex < checkoutIndex);
  assert.ok(checkoutIndex < restartIndex);
  assert.ok(restartIndex < healthIndex);
});

test('S1-S2 same image with checkout behind that fails healthcheck restores checkout and exits 1', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: NEXT_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(fixture, `deploy ${NEXT_SHA}`, {
    FAKE_DOCKER_HEALTH: 'fail',
  });

  assert.equal(result.status, 1);
  assert.match(
    result.stderr,
    new RegExp(`^luson-deploy: health check failed for ${NEXT_IMAGE}$`, 'm'),
  );
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  assert.equal(currentHead(fixture), PREV_SHA);
  const log = events(fixture);
  assert.ok(!log.some((line) => line.startsWith('backup ')));
  assert.ok(!log.some((line) => line.startsWith('docker pull ')));
  assert.ok(log.includes(`git -C ${fixture.repo} checkout --force --detach ${PREV_SHA}`));
  assert.equal(
    log.filter((line) => line === 'sudo /usr/bin/systemctl restart luson.service').length,
    2,
  );
});

test('S1 deploy-stream refuses malformed commands with exit 2 without touching anything', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const refused = [
    'deploy-stream',
    'deploy-stream ',
    'deploy-stream nope',
    `deploy-stream ${'A'.repeat(40)}`,
    `deploy-stream ${'g'.repeat(40)}`,
    `deploy-stream ${'1'.repeat(39)}`,
    `deploy-stream ${'1'.repeat(41)}`,
    `deploy-stream ${NEXT_SHA} extra`,
    `deploy-stream  ${NEXT_SHA}`,
  ];

  for (const command of refused) {
    const result = runDeploy(fixture, command);
    assert.equal(result.status, 2, `${JSON.stringify(command)}: ${result.stderr}`);
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, 'luson-deploy: refused command\n');
  }

  assert.deepEqual(events(fixture), []);
  assert.equal(currentHead(fixture), PREV_SHA);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
});

test('S1-S2-S3 deploy-stream loads the image from stdin and then deploys without pulling the target image', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    deployEnvMode: 0o644,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runDeploy(
    fixture,
    `deploy-stream ${NEXT_SHA}`,
    {},
    'image-stream-payload',
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(!result.stdout.includes(`luson-deploy: pulling ${NEXT_IMAGE}`));
  assertLine(result.stdout, 'luson-deploy: restarting luson.service');
  assertLine(result.stdout, `luson-deploy: healthy ${NEXT_IMAGE}`);
  assert.ok(result.stdout.includes(`${fixture.backups}/luson-test.dump`));
  assert.ok(result.stdout.includes('sha256: abc123def456'));

  const log = events(fixture);
  const loadIndex = eventIndex(log, (line) => line === 'docker load', 'docker load');
  const loadStdinIndex = eventIndex(
    log,
    (line) => line === 'load-stdin:image-stream-payload',
    'stdin consumed by docker load',
  );
  const inspectIndex = eventIndex(
    log,
    (line) => line === `docker image inspect ${NEXT_IMAGE}`,
    'image inspect',
  );
  const headIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} rev-parse HEAD`,
    'checkout HEAD read',
  );
  const backupIndex = eventIndex(
    log,
    (line) => line.startsWith(`backup --output ${fixture.backups} `),
    'backup invocation',
  );
  const fetchIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} fetch --prune origin`,
    'prune fetch',
  );
  const checkoutIndex = eventIndex(
    log,
    (line) => line === `git -C ${fixture.repo} checkout --force --detach ${NEXT_SHA}`,
    'checkout',
  );
  const restartIndex = eventIndex(
    log,
    (line) => line === 'sudo /usr/bin/systemctl restart luson.service',
    'systemd restart',
  );
  const healthIndex = eventIndex(
    log,
    (line) => line === 'healthcheck',
    'healthcheck',
  );

  assert.ok(loadIndex < loadStdinIndex);
  assert.ok(loadStdinIndex < inspectIndex);
  assert.ok(inspectIndex < headIndex);
  assert.ok(headIndex < backupIndex);
  assert.ok(backupIndex < fetchIndex);
  assert.ok(fetchIndex < checkoutIndex);
  assert.ok(checkoutIndex < restartIndex);
  assert.ok(restartIndex < healthIndex);
  assert.ok(!log.some((line) => line.startsWith('docker pull ')));
  assert.ok(!log.some((line) => line.startsWith('sleep ')));

  const backupLine = log[backupIndex];
  assert.ok(backupLine.includes(` cwd=${fixture.repo} `));
  assert.ok(
    backupLine.includes(
      `COMPOSE_ENV_FILES=${fixture.secrets}/luson.env,${fixture.deployEnv}`,
    ),
  );
  assert.ok(backupLine.includes(`deploy_env=LUSON_IMAGE=${PREV_IMAGE}`));
  assert.ok(backupLine.includes(`head=${PREV_SHA}`));

  assert.equal(currentHead(fixture), NEXT_SHA);
  assert.equal(
    readFileSync(fixture.deployEnv, 'utf8'),
    `LUSON_IMAGE=${NEXT_IMAGE}\n`,
  );
  assert.equal(statSync(fixture.deployEnv).mode & 0o777, 0o600);
  assert.deepEqual(readdirSync(fixture.secrets).sort(), ['deploy.env', 'luson.env']);
});

test('S2 deploy-stream docker load failure exits 1 without backup, checkout, deploy.env or unit changes', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(
    fixture,
    `deploy-stream ${NEXT_SHA}`,
    { FAKE_DOCKER_FAIL_LOAD: '1' },
    'image-stream-payload',
  );

  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.match(result.stderr, /^luson-deploy: loading image failed$/m);
  assert.equal(currentHead(fixture), PREV_SHA);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  const log = events(fixture);
  assert.ok(log.includes('docker load'));
  assert.ok(log.includes('load-stdin:image-stream-payload'));
  assert.ok(!log.some((line) => line.startsWith('docker image inspect ')));
  assert.ok(!log.some((line) => line.startsWith('backup ')));
  assert.ok(!log.some((line) => line.startsWith('git ')));
  assert.ok(!log.some((line) => line.startsWith('sudo ')));
});

test('S2 deploy-stream missing image after load exits 1 without backup, checkout, deploy.env or unit changes', (t) => {
  const fixture = createFixture({
    head: PREV_SHA,
    prevImage: PREV_IMAGE,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(
    fixture,
    `deploy-stream ${NEXT_SHA}`,
    { FAKE_DOCKER_MISSING_IMAGE: NEXT_IMAGE },
    'image-stream-payload',
  );

  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'luson-deploy: loading image failed\n');
  assert.equal(currentHead(fixture), PREV_SHA);
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  const log = events(fixture);
  assert.ok(log.includes('docker load'));
  assert.ok(log.includes('load-stdin:image-stream-payload'));
  assert.ok(log.includes(`docker image inspect ${NEXT_IMAGE}`));
  assert.ok(!log.some((line) => line.startsWith('backup ')));
  assert.ok(!log.some((line) => line.startsWith('git ')));
  assert.ok(!log.some((line) => line.startsWith('sudo ')));
});

test('S2-S3 deploy-stream same SHA and checkout is a no-op that still consumes stdin, exits 0 and does not back up or restart', (t) => {
  const fixture = createFixture({
    head: NEXT_SHA,
    prevImage: NEXT_IMAGE,
    deployEnvMode: 0o644,
    commits: [NEXT_SHA],
  });
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const deployEnvBefore = snapshotDeployEnv(fixture);

  const result = runDeploy(
    fixture,
    `deploy-stream ${NEXT_SHA}`,
    {},
    'image-stream-payload',
  );

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, `luson-deploy: healthy ${NEXT_IMAGE}\n`);
  assert.equal(result.stderr, '');
  assertDeployEnvUntouched(fixture, deployEnvBefore);
  assert.equal(currentHead(fixture), NEXT_SHA);
  const log = events(fixture);
  assert.deepEqual(log, [
    'docker load',
    'load-stdin:image-stream-payload',
    `docker image inspect ${NEXT_IMAGE}`,
    `git -C ${fixture.repo} rev-parse HEAD`,
  ]);
});
