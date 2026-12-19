// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { applyClientSeo, type ResolvedPageSeo } from '../../src/shared/seo';

const seo: ResolvedPageSeo = {
  title: '测试标题',
  description: '测试描述',
  canonical: 'https://his.fm/episodes',
  ogImageUrl: 'https://his.fm/images/episode-01.webp',
  noindex: false,
  ogType: 'website',
  siteName: 'his.fm',
  locale: 'zh_CN',
};

describe('seo client', () => {
  beforeEach(() => {
    document.head.innerHTML = '<title>旧标题</title><meta name="description" content="旧描述" />';
  });
  afterEach(() => {
    document.head.innerHTML = '';
  });

  it('upserts canonical, og, twitter, robots and json-ld tags on navigation', () => {
    applyClientSeo({ ...seo, ogType: 'article', noindex: true }, [{ '@type': 'PodcastSeries' }]);
    expect(document.title).toBe('测试标题');
    expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toBe(seo.canonical);
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, follow');
    expect(document.querySelector('meta[property="og:type"]')?.getAttribute('content')).toBe('article');
    expect(document.querySelector('meta[property="og:site_name"]')?.getAttribute('content')).toBe('his.fm');
    expect(document.querySelector('meta[property="og:locale"]')?.getAttribute('content')).toBe('zh_CN');
    expect(document.querySelector('meta[name="twitter:image"]')?.getAttribute('content')).toBe(
      seo.ogImageUrl,
    );
    expect(document.querySelector('script[type="application/ld+json"]')?.textContent).toContain(
      'PodcastSeries',
    );

    applyClientSeo({ ...seo, ogType: 'music.song', title: '下一页' }, [{ a: 1 }, { b: 2 }]);
    expect(document.querySelector('meta[property="og:type"]')?.getAttribute('content')).toBe('music.song');
    expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow');
    expect(document.querySelectorAll('script[type="application/ld+json"]')).toHaveLength(1);
    expect(document.title).toBe('下一页');
  });
});
