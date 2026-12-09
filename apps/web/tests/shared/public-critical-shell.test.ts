import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import criticalCss from '../../src/public/public-critical.generated';

describe('public critical shell', () => {
  it('keeps the shipped critical bundle generated from current public CSS', () => {
    const result = spawnSync(process.execPath, ['scripts/generate-public-critical.mjs', '--check'], {
      cwd: new URL('../../', import.meta.url),
      encoding: 'utf8',
    });
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(criticalCss).toContain('html[data-public-theme]');
    expect(criticalCss).toContain('.site-header');
    expect(criticalCss).toContain('.home-hero');
  });
});
