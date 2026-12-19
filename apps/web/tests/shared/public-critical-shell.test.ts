import { spawnSync } from 'node:child_process';
import { transform } from 'lightningcss';
import { describe, expect, it } from 'bun:test';
import criticalCss from '../../src/public/public-critical.generated';

const descendantIsSelectors = [
  '.public-site :is(h1,h2,h3,h4,p,figure)',
  '.public-site[data-theme=interval] :is(.hero-visual,.hero-copy)',
  '.public-site[data-theme=window-seat][data-home=true] :is(.brand-caption,.menu-button)',
  '.public-site :is(.stillwood-copy,.broadcast-more) svg',
  '.public-site :is(.episode-topics h3,.episode-topics p,.topic-sources)',
  '.public-site .related-episodes :is(.art-arrow,.episode-card>p,.episode-bottom)',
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
    expect(criticalCss).toContain('.stillwood-broadcast');
  });

  it('keeps Stillwood stable and preserves the Safari scroll timeline as a longhand', () => {
    expect(criticalCss).toMatch(/\.stillwood-hero\{[^}]*min-height:calc\(100svh/);
    expect(criticalCss).toMatch(/\.stillwood-hero::?after\{[^}]*animation-timeline:scroll\(root\)/);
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
