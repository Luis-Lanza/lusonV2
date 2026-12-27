// Regression coverage for the production deployment configuration
// (odd/tasks/production-deployment.md, S3-S7 and S11-S12): the compose defaults
// and overrides, the refusal when LUSON_HTTPS_PORT is missing, the deploy
// workflow contract, and the server deployment page. It resolves compose.yaml
// with placeholder files and placeholder environment only — never a real
// secret — and runs without a database under `node --test apps/web/e2e/*.test.mjs`,
// the step `.github/workflows/verify.yml` already invokes.

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const repoRoot = path.resolve(webRoot, '..', '..');
const placeholder = 'placeholder-not-a-secret';

function composeEnv(tmp, overrides) {
  const env = {
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
  };
  // Only the variables Compose itself needs from the host; no host LUSON_*
  // value can leak into the defaults/overrides under test.
  for (const key of ['DOCKER_CONFIG', 'DOCKER_HOST', 'XDG_RUNTIME_DIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  const values = {
    LUSON_PROFILE: 'production',
    LUSON_ORIGIN: 'https://luson.invalid',
    LUSON_HTTPS_PORT: '8443',
    LUSON_DB_PASSWORD_FILE: path.join(tmp, 'database_password'),
    LUSON_DATABASE_URL_FILE: path.join(tmp, 'database_url'),
    LUSON_TLS_CERT_FILE: path.join(tmp, 'tls_cert'),
    LUSON_TLS_KEY_FILE: path.join(tmp, 'tls_key'),
    ...overrides,
  };
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

function runCompose(args, overrides = {}) {
  const tmp = mkdtempSync(path.join(tmpdir(), 'luson-production-config-'));
  try {
    for (const name of ['database_password', 'database_url', 'tls_cert', 'tls_key']) {
      writeFileSync(path.join(tmp, name), `${placeholder}\n`);
    }
    // An empty env file keeps a developer's untracked .env from affecting the
    // interpolation; every input under test arrives through the environment.
    const envFile = path.join(tmp, '.env.placeholder');
    writeFileSync(envFile, '');
    return spawnSync(
      'docker',
      ['compose', '-f', 'compose.yaml', '--env-file', envFile, 'config', ...args],
      { cwd: repoRoot, env: composeEnv(tmp, overrides), encoding: 'utf8' },
    );
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

function appPort(config, target) {
  const ports = config.services.app.ports.filter((port) => port.target === target);
  assert.equal(ports.length, 1, `expected one port entry for target ${target}`);
  const { host_ip: hostIp, published, protocol } = ports[0];
  return { hostIp, published, protocol };
}

test('compose defaults preserve the local trial', () => {
  const result = runCompose(['--format', 'json']);
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.services.app.image, 'luson-local:latest');
  assert.deepEqual(appPort(config, 8443), {
    hostIp: '127.0.0.1',
    published: '8443',
    protocol: 'tcp',
  });
});

test('compose overrides bind and image for production and never forwards the startup timeout', () => {
  const sha = 'a'.repeat(40);
  const image = `ghcr.io/luis-lanza/lusonv2:${sha}`;
  const result = runCompose(['--format', 'json'], {
    LUSON_BIND_ADDRESS: '100.87.2.50',
    LUSON_HTTPS_PORT: '443',
    LUSON_IMAGE: image,
    LUSON_STARTUP_TIMEOUT_SECONDS: '180',
  });
  assert.equal(result.status, 0, result.stderr);
  const config = JSON.parse(result.stdout);
  assert.equal(config.services.app.image, image);
  assert.deepEqual(appPort(config, 8443), {
    hostIp: '100.87.2.50',
    published: '443',
    protocol: 'tcp',
  });
  assert.ok(
    !('LUSON_STARTUP_TIMEOUT_SECONDS' in config.services.app.environment),
    'compose.yaml forwards LUSON_STARTUP_TIMEOUT_SECONDS even though no app service variable does',
  );
});

test('compose refuses to resolve without LUSON_HTTPS_PORT', () => {
  const result = runCompose(['--quiet'], { LUSON_HTTPS_PORT: undefined });
  assert.notEqual(result.status, 0, 'compose resolved without the required HTTPS port');
  assert.match(result.stderr, /LUSON_HTTPS_PORT/);
  assert.match(result.stderr, /Explicit HTTPS port required/);
});

const workflow = readFileSync(path.join(repoRoot, '.github/workflows/deploy.yml'), 'utf8');
const manualWorkflow = readFileSync(
  path.join(repoRoot, '.github/workflows/deploy-manual.yml'),
  'utf8',
);

test('deploy workflow triggers after verify completes on master with the expected permissions and concurrency', () => {
  assert.match(
    workflow,
    /^on:\s*\n\s*workflow_run:\s*\n\s*workflows:\s*\[verify\]\s*\n\s*types:\s*\[completed\]\s*\n\s*branches:\s*\[master\]/m,
  );
  assert.match(workflow, /^permissions:\s*$/m);
  assert.match(workflow, /^\s+contents:\s*read\s*$/m);
  assert.match(workflow, /^\s+packages:\s*write\s*$/m);
  assert.match(
    workflow,
    /^concurrency:\s*\n\s*group:\s*deploy-luson-server\s*\n\s*cancel-in-progress:\s*false\s*$/m,
  );
  assert.match(
    workflow,
    /github\.event\.workflow_run\.conclusion == 'success'[\s\S]*?github\.event\.workflow_run\.head_branch == 'master'/,
  );
});

test('deploy workflow pins the host key and streams the image with deploy-stream over SSH', () => {
  assert.match(workflow, /StrictHostKeyChecking=yes/);
  assert.match(workflow, /UserKnownHostsFile=/);
  assert.doesNotMatch(workflow, /StrictHostKeyChecking=no/);
  assert.match(workflow, /-o IdentitiesOnly=yes/);
  assert.match(workflow, /-o BatchMode=yes/);
  assert.match(workflow, /-o ConnectTimeout=30/);
  assert.match(
    workflow,
    /luson-server@\$\{SERVER_IP\}" deploy-stream "\$\{DEPLOY_SHA\}"/,
  );
  assert.doesNotMatch(
    workflow,
    /luson-server@\$\{SERVER_IP\}" deploy "\$\{DEPLOY_SHA\}"/,
  );
  assert.match(
    workflow,
    /DEPLOY_SHA:\s*\$\{\{\s*github\.event\.workflow_run\.head_sha\s*\}\}/,
  );
  assert.match(workflow, /"\$\{#DEPLOY_SHA\}" -ne 40/);
});

test('deploy and manual workflows stream the saved image with gzip and deploy-stream under pipefail', () => {
  for (const [name, text] of [
    ['deploy.yml', workflow],
    ['deploy-manual.yml', manualWorkflow],
  ]) {
    assert.match(
      text,
      /set -euo pipefail/,
      `${name} must run the streaming pipe under set -euo pipefail`,
    );
    assert.match(
      text,
      /docker pull "ghcr\.io\/luis-lanza\/lusonv2:\$\{DEPLOY_SHA\}"/,
      `${name} must pull the image on the runner`,
    );
    assert.match(
      text,
      /docker save "\$IMAGE" \| gzip -1 \| ssh/,
      `${name} must save the image with gzip and stream it over ssh`,
    );
    assert.match(
      text,
      /luson-server@\$\{SERVER_IP\}" deploy-stream "\$\{DEPLOY_SHA\}"/,
      `${name} must send the image with deploy-stream <sha>`,
    );
    assert.doesNotMatch(
      text,
      /luson-server@\$\{SERVER_IP\}" deploy "\$\{DEPLOY_SHA\}"/,
      `${name} must not ask the server to run deploy <sha>`,
    );
    assert.match(
      text,
      /::error::the deploy command on luson-server failed/,
      `${name} must report a failed deploy over ssh`,
    );
  }
});

test('deploy workflow pushes the GHCR image tagged by verified commit SHA with Tailscale OAuth', () => {
  assert.match(
    workflow,
    /^\s*tags:\s*ghcr\.io\/luis-lanza\/lusonv2:\$\{\{\s*github\.event\.workflow_run\.head_sha\s*\}\}\s*$/m,
  );
  assert.match(
    workflow,
    /ref:\s*\$\{\{\s*github\.event\.workflow_run\.head_sha\s*\}\}/,
  );
  assert.match(workflow, /oauth-client-id:\s*\$\{\{\s*secrets\.TS_OAUTH_CLIENT_ID\s*\}\}/);
  assert.match(workflow, /oauth-secret:\s*\$\{\{\s*secrets\.TS_OAUTH_CLIENT_SECRET\s*\}\}/);
  assert.match(workflow, /^\s*tags:\s*tag:ci\s*$/m);
});

const docs = readFileSync(path.join(repoRoot, 'docs/deployment-server.md'), 'utf8');

test('deployment docs pin the bare host known_hosts form and list only forwarded luson.env variables', () => {
  assert.match(docs, /100\.87\.2\.50 ssh-ed25519 AAAA\.\.\./);
  assert.doesNotMatch(docs, /\[100\.87\.2\.50\]:22/);

  const block = docs.match(/`luson\.env` holds only[\s\S]*?```text\n([\s\S]*?)```/);
  assert.ok(block, 'the luson.env listing was not found');
  const listing = block[1];
  for (const variable of [
    'LUSON_PROFILE',
    'LUSON_ORIGIN',
    'LUSON_HTTPS_PORT',
    'LUSON_BIND_ADDRESS',
    'LUSON_APP_UID',
    'LUSON_APP_GID',
    'LUSON_REQUEST_LOG',
    'LUSON_DB_PASSWORD_FILE',
    'LUSON_DATABASE_URL_FILE',
    'LUSON_TLS_CERT_FILE',
    'LUSON_TLS_KEY_FILE',
  ]) {
    assert.match(
      listing,
      new RegExp(`^${variable}=`, 'm'),
      `${variable} is missing from the documented luson.env listing`,
    );
  }
  assert.doesNotMatch(
    listing,
    /^LUSON_STARTUP_TIMEOUT_SECONDS=/m,
    'luson.env lists LUSON_STARTUP_TIMEOUT_SECONDS although compose.yaml does not forward it',
  );
  assert.match(
    docs,
    /LUSON_STARTUP_TIMEOUT_SECONDS[\s\S]{0,200}?documented in `docs\/local-deployment\.md`[\s\S]{0,200}?not forward[\s\S]{0,200}?default applies/,
  );
});

test('deployment docs document deploy-stream and why the workflows stream the image', () => {
  assert.match(docs, /`deploy-stream <sha>`/);
  assert.match(docs, /stdin/);
  assert.match(docs, /docker load/);
  assert.match(docs, /~20 KB\/s/);
});
