import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const repo = join(import.meta.dirname, '..');
const expectedVersion = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8')).version;
const expectedRevision = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();

const response = await fetch('https://his.fm/api/live', {
  headers: { Accept: 'application/json' },
  signal: AbortSignal.timeout(15000),
});
if (!response.ok) {
  console.error(`api/live HTTP ${response.status}`);
  process.exit(1);
}
const headerExpectations = [
  ['content-type', 'application/json; charset=utf-8'],
  ['cache-control', 'no-store'],
  ['x-robots-tag', 'noindex'],
  ['x-content-type-options', 'nosniff'],
];
let failed = false;
for (const [header, want] of headerExpectations) {
  const got = response.headers.get(header)?.toLowerCase() ?? null;
  const ok = got === want;
  console.log(
    `${ok ? 'ok' : 'FAIL'} header ${header}: ${JSON.stringify(got)}${ok ? '' : ` expected ${JSON.stringify(want)}`}`,
  );
  if (!ok) failed = true;
}
const live = await response.json();

const expectations = [
  ['status', 'ok'],
  ['service', 'his.fm'],
  ['version', expectedVersion],
  ['revision', expectedRevision],
  ['checks.db', 'ok'],
];

for (const [field, want] of expectations) {
  const got = field === 'checks.db' ? live?.checks?.db : live?.[field];
  const ok = got === want;
  console.log(
    `${ok ? 'ok' : 'FAIL'} ${field}: ${JSON.stringify(got)}${ok ? '' : ` expected ${JSON.stringify(want)}`}`,
  );
  if (!ok) failed = true;
}

if (failed) process.exit(1);
console.log('live verification passed');
