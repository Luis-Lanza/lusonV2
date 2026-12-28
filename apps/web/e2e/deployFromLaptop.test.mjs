// Behavior coverage for the manual laptop deploy script
// (odd/tasks/cd-manual-laptop.md, T2, S3 and S5). It runs the real
// deploy/deploy-from-laptop.sh through /bin/sh with fake docker, gzip and ssh
// executables first in PATH, so it never pulls images, touches a server or
// connects over SSH.

import assert from 'node:assert/strict';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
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
const scriptPath = path.join(repoTestsRoot, 'deploy', 'deploy-from-laptop.sh');

const SHA = '2222222222222222222222222222222222222222';
const IMAGE_REPO = 'ghcr.io/luis-lanza/lusonv2';
const IMAGE = `${IMAGE_REPO}:${SHA}`;
const DEPLOY_HOST = 'luson-server@100.87.2.50';
const REMOTE_COMMAND =
  "env SSH_ORIGINAL_COMMAND='deploy-stream " + SHA + "' /usr/local/bin/luson-deploy";
const USAGE = 'usage: deploy-from-laptop.sh <40 lowercase hex sha>';

function writeScript(file, content) {
  writeFileSync(file, content, { mode: 0o755 });
  chmodSync(file, 0o755);
}

const fakeDocker = `#!/bin/sh
log="$FAKE_LOG"
line="docker"
for a in "$@"; do
  line="$line $a"
done
printf '%s\\n' "$line" >> "$log"
if [ "$1" = "pull" ]; then
  if [ "\${FAKE_DOCKER_FAIL_PULL:-0}" = "1" ]; then
    echo "docker: pull failed" >&2
    exit 1
  fi
  exit 0
fi
if [ "$1" = "save" ]; then
  printf 'fake-docker-save:%s' "$2"
  exit 0
fi
echo "fake-docker: unsupported $1" >&2
exit 90
`;

const fakeGzip = `#!/bin/sh
log="$FAKE_LOG"
line="gzip"
for a in "$@"; do
  line="$line $a"
done
printf '%s\\n' "$line" >> "$log"
payload=$(cat)
printf 'fake-gzip:%s' "$payload"
exit 0
`;

const fakeSsh = `#!/bin/sh
log="$FAKE_LOG"
lines="ssh"
for a in "$@"; do
  lines="$lines
ssh-arg:$a"
done
payload=$(cat)
lines="$lines
ssh-stdin:\${payload}"
printf '%s\\n' "$lines" >> "$log"
if [ "\${FAKE_SSH_FAIL:-0}" = "1" ]; then
  echo "ssh: connection failed" >&2
  exit 1
fi
echo "fake-server: deploy started"
echo "fake-server: healthy \${2}"
exit 0
`;

function createFixture() {
  const root = mkdtempSync(path.join(tmpdir(), 'luson-deploy-from-laptop-test-'));
  const bin = path.join(root, 'bin');
  const log = path.join(root, 'events.log');
  mkdirSync(bin, { recursive: true });
  writeScript(path.join(bin, 'docker'), fakeDocker);
  writeScript(path.join(bin, 'gzip'), fakeGzip);
  writeScript(path.join(bin, 'ssh'), fakeSsh);
  writeFileSync(log, '');
  return { root, bin, log };
}

function runScript(fixture, args, envOverrides = {}) {
  const env = {
    PATH: `${fixture.bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
    HOME: fixture.root,
    LC_ALL: 'C',
    FAKE_LOG: fixture.log,
    ...envOverrides,
  };
  return spawnSync('/bin/sh', [scriptPath, ...args], {
    env,
    encoding: 'utf8',
    timeout: 20000,
  });
}

function events(fixture) {
  return readFileSync(fixture.log, 'utf8')
    .split('\n')
    .filter((line) => line.length > 0);
}

test('S3-S5 refuses every sha that is not exactly 40 lowercase hex without running docker, gzip or ssh', (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const invalidArgLists = [
    [],
    [''],
    ['a'.repeat(39)],
    ['a'.repeat(41)],
    ['A'.repeat(40)],
    ['g'.repeat(40)],
    [`${SHA} extra`],
    [SHA, 'extra'],
  ];

  for (const args of invalidArgLists) {
    const result = runScript(fixture, args);
    assert.equal(
      result.status,
      2,
      `${JSON.stringify(args)}: ${result.stderr}`,
    );
    assert.equal(result.stdout, '');
    assert.equal(result.stderr, `${USAGE}\n`);
  }

  assert.deepEqual(events(fixture), []);
});

test('S3-S5 happy path pulls the image then streams docker save through gzip -1 to the forced command and forwards server output', (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runScript(fixture, [SHA]);

  assert.equal(result.status, 0, result.stderr);
  assert.equal(
    result.stdout,
    `fake-server: deploy started\nfake-server: healthy ${REMOTE_COMMAND}\n`,
  );
  assert.equal(result.stderr, '');

  const log = events(fixture);
  for (const expected of [
    `docker pull ${IMAGE}`,
    `docker save ${IMAGE}`,
    'gzip -1',
    'ssh',
    `ssh-arg:${DEPLOY_HOST}`,
    `ssh-arg:${REMOTE_COMMAND}`,
    'ssh-stdin:fake-gzip:fake-docker-save:' + IMAGE,
  ]) {
    assert.notEqual(
      log.indexOf(expected),
      -1,
      `missing event ${JSON.stringify(expected)}\n${log.join('\n')}`,
    );
  }
  const pullIndex = log.indexOf(`docker pull ${IMAGE}`);
  assert.ok(pullIndex < log.indexOf(`docker save ${IMAGE}`), 'pull must happen before save');
  assert.ok(pullIndex < log.indexOf('gzip -1'), 'pull must happen before gzip');
  assert.ok(pullIndex < log.indexOf('ssh'), 'pull must happen before ssh');
  assert.equal(log.filter((line) => line === `docker save ${IMAGE}`).length, 1);
  assert.equal(log.filter((line) => line === 'gzip -1').length, 1);
  assert.equal(log.filter((line) => line === 'ssh').length, 1);
});

test('S3-S5 docker pull failure exits 1 with pull failed and never invokes gzip or ssh', (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runScript(fixture, [SHA], { FAKE_DOCKER_FAIL_PULL: '1' });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, 'docker: pull failed\ndeploy-from-laptop: pull failed\n');
  assert.deepEqual(events(fixture), [`docker pull ${IMAGE}`]);
});

test('S3-S5 ssh failure exits 1 with deploy on server failed', (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));

  const result = runScript(fixture, [SHA], { FAKE_SSH_FAIL: '1' });

  assert.equal(result.status, 1);
  assert.equal(result.stdout, '');
  assert.equal(
    result.stderr,
    'ssh: connection failed\ndeploy-from-laptop: deploy on server failed\n',
  );
  const log = events(fixture);
  assert.ok(log.includes(`docker pull ${IMAGE}`));
  assert.ok(log.includes(`docker save ${IMAGE}`));
  assert.ok(log.includes('gzip -1'));
  assert.ok(log.includes('ssh'));
});

test('S3-S5 honors LUSON_IMAGE_REPO and LUSON_DEPLOY_HOST overrides', (t) => {
  const fixture = createFixture();
  t.after(() => rmSync(fixture.root, { recursive: true, force: true }));
  const overrideRepo = 'registry.example.test/luson';
  const overrideImage = `${overrideRepo}:${SHA}`;
  const overrideHost = 'deployer@example.test';

  const result = runScript(fixture, [SHA], {
    LUSON_IMAGE_REPO: overrideRepo,
    LUSON_DEPLOY_HOST: overrideHost,
  });

  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stderr, '');
  assert.ok(result.stdout.includes('fake-server: deploy started'));

  const log = events(fixture);
  assert.ok(log.includes(`docker pull ${overrideImage}`));
  assert.ok(log.includes(`docker save ${overrideImage}`));
  assert.ok(log.includes('gzip -1'));
  assert.ok(log.includes(`ssh-arg:${overrideHost}`));
  assert.ok(log.includes(`ssh-arg:${REMOTE_COMMAND}`));
  assert.ok(log.includes('ssh-stdin:fake-gzip:fake-docker-save:' + overrideImage));
});

test('S5 the script is executable and passes sh -n', () => {
  assert.ok(statSync(scriptPath).mode & 0o111, 'script must be executable');
  const result = spawnSync('/bin/sh', ['-n', scriptPath], {
    encoding: 'utf8',
    timeout: 20000,
  });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, '');
  assert.equal(result.stderr, '');
});
