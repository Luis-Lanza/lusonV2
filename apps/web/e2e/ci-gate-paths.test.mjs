// The CI gate names files. Nothing checked that the files it names still exist.
//
// Nine rounds of the feature-folder move (odd/tasks/refactor-frontend.md, T5) relocated almost every
// module under `apps/web/src`, and the commands written down in workflows, verification runners,
// package manifests and build configs kept pointing at the old flat tree. The one that failed
// silently is `odd/verification/admin-soft-delete/d5-green-runner.sh`: it passes two live specifiers
// and two dead ones to `npm test --`, and Vitest treats multiple positional filters as OR, so it ran
// 2 of the 4 files it was asked for and exited 0. Eighty-one tests were dropped without a red.
//
// So this file reads those gate files as data and asserts every literal `src/...` path they name
// still resolves on disk. It is a `node:test` file on purpose: `node --test apps/web/e2e/*.test.mjs`
// from the repository root is the step `.github/workflows/verify.yml` already runs (and what
// `npm run test:r05` invokes), so the check runs without a new workflow step.
//
// Scope, deliberately: workflows, shell scripts, `package.json` manifests and web build/type configs.
// Markdown is out of scope. A README or a task log legitimately narrates what a path *used to be*
// ("`src/point-of-sale.css` stayed at the root"), and a probe that forbade that would force the
// history to be rewritten into a lie. Historical receipts under `odd/design/**` name paths from a
// past state for the same reason. Gates are different: a gate that names a dead path either lies
// about what it ran or fails, and this one failed open.

import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(here, '..');
const repoRoot = path.resolve(webRoot, '..', '..');

// Skips generated trees, dependency trees and the fixture/cache directories the suites create.
// `.git` matters twice over: the candidate views under `.git/gentle-ai/` are copies of this tree and
// must never be scanned as if they were the tree.
const skipDirectories = new Set([
  '.cache',
  '.git',
  '.venv',
  'coverage',
  'dist',
  'node_modules',
  'playwright-report',
  'test-results',
  'vendor',
]);

// A gate file is something a runner or a build reads as instructions: a workflow, a script, a
// package manifest or a web build/type configuration.
function isGateFile(relative) {
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/.test(relative)) return true;
  if (relative.endsWith('.sh')) return true;
  if (path.posix.basename(relative) === 'package.json') return true;
  if (/^apps\/web\/(?:vite|playwright)\.config\.ts$/.test(relative)) return true;
  if (/^apps\/web\/tsconfig(?:\.[^/]+)?\.json$/.test(relative)) return true;
  if (relative === 'apps/web/biome.jsonc') return true;
  return false;
}

function collectGateFiles(directory, found) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (skipDirectories.has(entry.name)) continue;
      collectGateFiles(absolute, found);
      continue;
    }
    if (!entry.isFile()) continue;
    const relative = path.relative(repoRoot, absolute).split(path.sep).join('/');
    if (isGateFile(relative)) found.push(relative);
  }
  return found;
}

// A literal file path, not a glob and not prose. `apps/web/src/a/b.test.ts` and `src/a/b.test.ts`
// are both accepted: the workflow's step working directory and the runners' own `cd` both put a bare
// `src/...` at the web root, which is where every one of them is written from.
const literalPathPattern =
  /(?<![\w./@-])((?:\.\/)?(?:apps\/web\/)?src\/[A-Za-z0-9_@.-]+(?:\/[A-Za-z0-9_@.-]+)*\.(?:tsx?|css|m?js|cjs|json))/g;

function literalPathsNamedBy(relative) {
  const source = readFileSync(path.join(repoRoot, relative), 'utf8');
  const names = [];
  for (const [index, line] of source.split('\n').entries()) {
    for (const match of line.matchAll(literalPathPattern)) {
      names.push({ token: match[1], line: index + 1 });
    }
  }
  return names;
}

// `./src/x.ts` and `src/x.ts` are both relative to the web app; `apps/web/src/x.ts` is relative to
// the repository root. The token on its own has to resolve under one of them.
function resolveTargets(token) {
  const relative = token.replace(/^\.\//, '');
  if (relative.startsWith('apps/web/')) return [path.join(repoRoot, relative)];
  return [path.join(webRoot, relative), path.join(repoRoot, relative)];
}

test('every literal src path named by a workflow, script, package manifest or config resolves', () => {
  const gateFiles = collectGateFiles(repoRoot, []).sort();
  // The walk is the check's own input. An empty or implausibly small result would make every
  // assertion below vacuously true, which is the failure mode this file exists to remove.
  assert.ok(gateFiles.length >= 10, `the gate-file walk found only ${gateFiles.length} files`);

  const unresolved = [];
  let checked = 0;
  for (const gateFile of gateFiles) {
    for (const { token, line } of literalPathsNamedBy(gateFile)) {
      checked += 1;
      if (!resolveTargets(token).some((target) => existsSync(target))) {
        unresolved.push(`${gateFile}:${line} names ${token}`);
      }
    }
  }

  assert.ok(checked > 0, 'the gate files name no src path at all, so this check saw nothing');
  assert.deepEqual(
    unresolved,
    [],
    `gate files name paths that do not exist:\n  ${unresolved.join('\n  ')}`,
  );
});

test('the verify workflow runs the seam spec that exists', () => {
  const workflow = readFileSync(path.join(repoRoot, '.github/workflows/verify.yml'), 'utf8');
  assert.match(
    workflow,
    /npm test -- src\/features\/transfer\/transferUnifiedReconciliationSeam\.test\.ts/,
    'the go-postgresql seam step no longer names the seam spec at its current path',
  );
  assert.ok(
    existsSync(path.join(webRoot, 'src/features/transfer/transferUnifiedReconciliationSeam.test.ts')),
    'the seam spec the workflow names does not exist',
  );
});

test('the test config still includes specs inside a feature folder', () => {
  const config = readFileSync(path.join(webRoot, 'vite.config.ts'), 'utf8');
  // A spec filtered by positional argument (`npm test -- src/features/x/y.test.ts`) is only run if
  // the include globs reach it. A config narrowed to the src root would make such a filter match
  // nothing and exit 0 — the same silent drop, one level up.
  assert.match(
    config,
    /include:\s*\[[^\]]*'src\/\*\*\/\*\.test\.ts'/,
    'vite.config.ts no longer includes src/**/*.test.ts, so a spec inside a feature folder cannot be filtered and run',
  );
});
