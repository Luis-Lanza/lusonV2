// Contract coverage for the manual production deploy workflow
// (odd/tasks/deployment-updates.md, T2, S3 and S6): the on-demand workflow takes
// a full commit SHA and an optional build flag, verifies or builds the GHCR
// image, joins the tailnet and runs the same forced deploy command as deploy.yml.
// It also pins the trigger, concurrency and forced-command contract of the
// existing verify.yml and deploy.yml workflows, because S6 requires them to stay
// untouched while this test runs inside verify's existing node:test step. Like
// productionDeploymentConfig.test.mjs, it uses node builtins only and never
// reads or writes a secret.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '..', '..', '..');

function readWorkflow(name) {
  return readFileSync(path.join(repoRoot, '.github', 'workflows', name), 'utf8');
}

const manual = readWorkflow('deploy-manual.yml');
const verify = readWorkflow('verify.yml');
const deploy = readWorkflow('deploy.yml');

test('manual deploy workflow is dispatch-only with sha/build inputs, permissions and shared concurrency', () => {
  assert.match(manual, /^name:\s*deploy-manual\s*$/m);
  assert.match(
    manual,
    /^on:\s*\n\s*workflow_dispatch:\s*\n\s*inputs:\s*\n/m,
    'deploy-manual.yml must trigger only through workflow_dispatch with inputs',
  );
  assert.doesNotMatch(
    manual,
    /^(push|pull_request|workflow_run):/m,
    'deploy-manual.yml must not also trigger automatically',
  );

  assert.match(
    manual,
    /^\s+sha:\s*\n(?:\s+[^\n]*\n)*?\s+required:\s*true\s*$/m,
    'sha must be a required workflow_dispatch input',
  );
  assert.match(
    manual,
    /^\s+sha:\s*\n(?:\s+[^\n]*\n)*?\s+type:\s*string\s*$/m,
    'sha must be a string workflow_dispatch input',
  );
  assert.match(
    manual,
    /^\s+build:\s*\n(?:\s+[^\n]*\n)*?\s+default:\s*false\s*$/m,
    'build must default to false',
  );
  assert.match(
    manual,
    /^\s+build:\s*\n(?:\s+[^\n]*\n)*?\s+type:\s*boolean\s*$/m,
    'build must be a boolean workflow_dispatch input',
  );

  assert.match(
    manual,
    /^permissions:\s*\n\s+contents:\s*read\s*\n\s+packages:\s*write\s*$/m,
  );
  assert.match(
    manual,
    /^concurrency:\s*\n\s*group:\s*deploy-luson-server\s*\n\s*cancel-in-progress:\s*false\s*$/m,
    'manual deploys must serialize with deploy.yml on deploy-luson-server',
  );
});

test('manual deploy workflow validates sha as 40 lowercase hex and fails with ::error::', () => {
  assert.match(manual, /DEPLOY_SHA:\s*\$\{\{\s*inputs\.sha\s*\}\}/);
  assert.match(
    manual,
    /"?\$\{DEPLOY_SHA\}"?\s+in|case\s+"?\$\{DEPLOY_SHA\}"?\s+in/,
    'the sha input must be pattern-checked',
  );
  assert.match(manual, /\[!0-9a-f\]/, 'sha must reject uppercase and non-hex characters');
  assert.match(manual, /"\$\{#DEPLOY_SHA\}"\s+-ne\s+40/, 'sha must be exactly 40 characters');
  assert.match(manual, /echo "::error::/, 'an invalid sha must emit an ::error:: line');
  assert.match(manual, /exit 1/, 'an invalid sha must fail the job');
});

test('manual deploy workflow logs in to GHCR and verifies the image exists unless building it', () => {
  assert.match(manual, /uses:\s*docker\/login-action@v3/);
  assert.match(manual, /registry:\s*ghcr\.io/);
  assert.match(manual, /username:\s*\$\{\{\s*github\.actor\s*\}\}/);
  assert.match(manual, /password:\s*\$\{\{\s*secrets\.GITHUB_TOKEN\s*\}\}/);
  assert.match(manual, /if:\s*\$\{\{\s*!\s*inputs\.build\s*\}\}/);
  assert.match(manual, /docker buildx imagetools inspect/);
  assert.match(manual, /ghcr\.io\/luis-lanza\/lusonv2:\$\{DEPLOY_SHA\}/);
  assert.match(
    manual,
    /build=true/,
    'a missing image must tell the operator to dispatch again with build=true',
  );
});

test('manual deploy workflow checks out the sha and builds and pushes the image when build is true', () => {
  assert.match(manual, /if:\s*\$\{\{\s*inputs\.build\s*\}\}/);
  assert.match(manual, /uses:\s*actions\/checkout@v7/);
  assert.match(manual, /ref:\s*\$\{\{\s*inputs\.sha\s*\}\}/);
  assert.match(manual, /uses:\s*docker\/setup-buildx-action@v3/);
  assert.match(manual, /uses:\s*docker\/build-push-action@v6/);
  assert.match(manual, /push:\s*true/);
  assert.match(
    manual,
    /tags:\s*ghcr\.io\/luis-lanza\/lusonv2:\$\{\{\s*inputs\.sha\s*\}\}/,
    'the pushed image must use the dispatched sha as its tag',
  );
});

test('manual deploy workflow joins the tailnet with OAuth and runs the forced deploy command over SSH', () => {
  assert.match(manual, /uses:\s*tailscale\/github-action@v3/);
  assert.match(manual, /oauth-client-id:\s*\$\{\{\s*secrets\.TS_OAUTH_CLIENT_ID\s*\}\}/);
  assert.match(manual, /oauth-secret:\s*\$\{\{\s*secrets\.TS_OAUTH_CLIENT_SECRET\s*\}\}/);
  assert.match(manual, /^\s*tags:\s*tag:ci\s*$/m);

  assert.match(manual, /StrictHostKeyChecking=yes/);
  assert.doesNotMatch(manual, /StrictHostKeyChecking=no/);
  assert.match(manual, /UserKnownHostsFile=/);
  assert.match(manual, /-o IdentitiesOnly=yes/);
  assert.match(manual, /-o BatchMode=yes/);
  assert.match(manual, /-o ConnectTimeout=30/);
  assert.match(manual, /set -euo pipefail/);
  assert.match(
    manual,
    /docker pull "ghcr\.io\/luis-lanza\/lusonv2:\$\{DEPLOY_SHA\}"/,
    'the runner must pull the image into its own daemon',
  );
  assert.match(
    manual,
    /docker save "\$IMAGE" \| gzip -1 \| ssh/,
    'the runner must stream the saved image to the server over ssh',
  );
  assert.match(
    manual,
    /luson-server@\$\{SERVER_IP\}" deploy-stream "\$\{DEPLOY_SHA\}"/,
    'the remote command must be the server forced command deploy-stream <sha>',
  );
  assert.doesNotMatch(
    manual,
    /luson-server@\$\{SERVER_IP\}" deploy "\$\{DEPLOY_SHA\}"/,
    'the manual workflow must not ask the server to run deploy <sha>',
  );
  assert.match(manual, /::error::the deploy command on luson-server failed/);
  assert.match(manual, /SSH_PRIVATE_KEY:\s*\$\{\{\s*secrets\.SSH_PRIVATE_KEY\s*\}\}/);
  assert.match(manual, /SSH_KNOWN_HOSTS:\s*\$\{\{\s*secrets\.SSH_KNOWN_HOSTS\s*\}\}/);
  assert.match(manual, /SERVER_IP:\s*\$\{\{\s*secrets\.SERVER_IP\s*\}\}/);
  assert.doesNotMatch(manual, /100\.87\.2\.50/, 'the server IP must come from the secret, never be hardcoded');
});

test('manual deploy workflow pulls the image on the runner after verifying or building it', () => {
  const inspect = manual.indexOf('docker buildx imagetools inspect');
  const build = manual.indexOf('uses: docker/build-push-action@v6');
  const pull = manual.indexOf('docker pull "ghcr.io/luis-lanza/lusonv2:${DEPLOY_SHA}"');
  assert.ok(inspect >= 0, 'deploy-manual.yml must verify the image with imagetools inspect');
  assert.ok(build >= 0, 'deploy-manual.yml must build and push the image when build is true');
  assert.ok(pull >= 0, 'deploy-manual.yml must pull the image on the runner');
  assert.ok(
    pull > inspect,
    'with build=false the runner pull must happen after imagetools inspect succeeds',
  );
  assert.ok(
    pull > build,
    'with build=true the runner pull must happen after build and push',
  );
});

test('verify and deploy keep their trigger, concurrency and forced-command contracts', () => {
  assert.match(verify, /^on:\s*\n\s*push:\s*\n\s*branches:\s*\[master\]\s*\n\s*pull_request:/m);
  assert.match(
    verify,
    /node --test apps\/web\/e2e\/\*\.test\.mjs/,
    'verify.yml must keep invoking the e2e glob that runs this test',
  );

  assert.match(
    deploy,
    /^on:\s*\n\s*workflow_run:\s*\n\s*workflows:\s*\[verify\]\s*\n\s*types:\s*\[completed\]\s*\n\s*branches:\s*\[master\]/m,
  );
  assert.match(
    deploy,
    /^concurrency:\s*\n\s*group:\s*deploy-luson-server\s*\n\s*cancel-in-progress:\s*false\s*$/m,
  );
  assert.match(deploy, /StrictHostKeyChecking=yes/);
  assert.doesNotMatch(deploy, /StrictHostKeyChecking=no/);
  assert.match(deploy, /-o IdentitiesOnly=yes/);
  assert.match(deploy, /-o BatchMode=yes/);
  assert.match(deploy, /-o ConnectTimeout=30/);
  assert.match(deploy, /set -euo pipefail/);
  assert.match(deploy, /docker pull "ghcr\.io\/luis-lanza\/lusonv2:\$\{DEPLOY_SHA\}"/);
  assert.match(deploy, /docker save "\$IMAGE" \| gzip -1 \| ssh/);
  assert.match(deploy, /luson-server@\$\{SERVER_IP\}" deploy-stream "\$\{DEPLOY_SHA\}"/);
  assert.doesNotMatch(deploy, /luson-server@\$\{SERVER_IP\}" deploy "\$\{DEPLOY_SHA\}"/);
  assert.match(deploy, /::error::the deploy command on luson-server failed/);
  assert.match(deploy, /DEPLOY_SHA:\s*\$\{\{\s*github\.event\.workflow_run\.head_sha\s*\}\}/);
});
