import { spawnSync } from 'node:child_process';
import { transform } from 'lightningcss';
import { describe, expect, it } from 'vitest';
import criticalCss from '../../src/public/public-critical.generated';

const descendantIsSelectors = [
  '.public-site :is(h1,h2,h3,p,figure)',
  '.public-site[data-theme=tidal-hours] :is(.hero-seal,.hero-baseline)',
  '.public-site[data-theme=interval] :is(.hero-overline,.hero-copy h1)',
  '.public-site[data-theme=grove] :is(.hero-feature,.hero-baseline)',
  '.public-site :is(.episode-topics h3,.episode-topics p,.topic-sources)',
  '.public-site .related-episodes :is(.episode-art .framed-cover-copy,.art-arrow,.episode-card>p,.episode-bottom)',
];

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

  it('preserves descendant :is() combinators and valid CSS syntax after minification', () => {
    for (const selector of descendantIsSelectors) {
      expect(criticalCss).toContain(selector);
      expect(criticalCss).not.toContain(selector.replace(' :is(', ':is('));
    }
    const reparsed = transform({
      filename: 'public-critical.css',
      code: Buffer.from(criticalCss),
      minify: true,
    });
    expect(reparsed.warnings).toEqual([]);
  });
});
