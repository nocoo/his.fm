import { describe, expect, it } from 'vitest';
import type { PublicEpisode } from '../../src/shared/episode';
import { parseSeoOverride, siteSeoSchema, siteSeoUpdateSchema } from '../../src/shared/seo';
import { injectSeoIntoHtml, seoHeadTags } from '../../src/shared/seo-head';
import {
  breadcrumbJsonLd,
  episodeBreadcrumbs,
  podcastAuthorJsonLd,
  podcastEpisodeJsonLd,
  podcastSeriesJsonLd,
} from '../../src/shared/seo-jsonld';
import {
  resolveAboutPageSeo,
  resolveCatalogueSeo,
  resolveEpisodePageSeo,
  resolveSiteDefaults,
} from '../../src/shared/seo-resolve';
import { agentOpenApi } from '../../worker/agent-contract';

const origin = 'https://his.fm';
const site = siteSeoSchema.parse({});
const category = {
  id: 'learning',
  name: '每日手冲',
  icon: 'coffee' as const,
  color: 'amber' as const,
  seo: { description: '整理 AI 动态。', noindex: false },
};
const episode: PublicEpisode = {
  id: '1',
  version: 1,
  slug: 'note',
  episodeNumber: 3,
  title: '测试节目',
  summary: '摘要',
  lead: '',
  researchNote: '',
  credits: '',
  body: '',
  topics: [],
  coverUrl: '/images/episode-01.webp',
  category: 'manager-notes',
  tags: [],
  mentions: [],
  durationSeconds: 60,
  audioUrl: null,
  status: 'published',
  featured: false,
  publishedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '',
  updatedAt: '2026-01-01T00:00:00.000Z',
  canonical: `${origin}/episodes/manager-notes/note`,
  pageSeo: resolveSiteDefaults(site, origin),
};

describe('SEO schemas and podcast metadata', () => {
  it('validates overrides, defaults, author identity, cover URLs, owner emails and OpenAPI exposure', () => {
    expect(parseSeoOverride('{"title":"x","noindex":true}')).toEqual({ title: 'x', noindex: true });
    expect(parseSeoOverride('not-json')).toEqual({});
    expect(parseSeoOverride({ ogImageUrl: '' })).toEqual({});
    expect(parseSeoOverride(null)).toEqual({});
    expect(site.defaultOgImageUrl).toBe('/brand/share.jpg');
    expect(siteSeoSchema.parse({ defaultOgImageUrl: '' }).defaultOgImageUrl).toBe('');
    expect(siteSeoUpdateSchema.parse({ version: 1, defaultOgImageUrl: '' })).toEqual({
      version: 1,
      defaultOgImageUrl: '',
    });
    expect(siteSeoUpdateSchema.parse({ version: 3, defaultTitle: 'New' })).not.toHaveProperty(
      'podcastAuthorType',
    );
    expect(
      siteSeoSchema.parse({ podcastAuthorUrl: ' https://author.example.test/about ' }).podcastAuthorUrl,
    ).toBe('https://author.example.test/about');
    expect(siteSeoSchema.parse({ podcastOwnerEmail: ' owner@example.test ' }).podcastOwnerEmail).toBe(
      'owner@example.test',
    );
    for (const ok of [
      '',
      '/brand/podcast.jpg',
      '/images/a.png',
      '/media/a.jpg',
      'https://f.no.mt/a.PNG?v=2',
    ]) {
      expect(siteSeoSchema.safeParse({ podcastCoverUrl: ok }).success).toBe(true);
    }
    for (const bad of [
      '/images/a.webp',
      '/images/../x.png',
      'http://cdn.test/a.png',
      'https://u:p@a.test/a.png',
    ]) {
      expect(siteSeoSchema.safeParse({ podcastCoverUrl: bad }).success).toBe(false);
    }
    for (const bad of ['/about', 'http://a.test', 'https://u:p@a.test', 'not-url']) {
      expect(siteSeoSchema.safeParse({ podcastAuthorUrl: bad }).success).toBe(false);
    }
    for (const bad of ['not-email', 'Owner <a@b.test>', 'a@b.test\nBcc: c@d.test']) {
      expect(siteSeoSchema.safeParse({ podcastOwnerEmail: bad }).success).toBe(false);
    }
    const contract = agentOpenApi(origin);
    expect(contract.paths['/seo'].get?.['x-required-scopes']).toEqual(['prompts:read']);
    expect(contract.paths['/seo'].put?.['x-required-scopes']).toEqual(['prompts:write']);
    expect(contract.components.schemas.SiteSeo.properties).toHaveProperty('podcastCoverUrl');
  });
});

describe('SEO resolution, head injection and JSON-LD', () => {
  it('resolves site, about, catalogue and episode metadata with override precedence and clamping', () => {
    expect(resolveSiteDefaults(site, origin).canonical).toBe(`${origin}/`);
    expect(resolveAboutPageSeo(site, origin).canonical).toBe(`${origin}/about`);
    expect(resolveCatalogueSeo(site, origin, 0).noindex).toBe(true);
    expect(resolveCatalogueSeo(site, origin, 0, category).noindex).toBe(true);
    expect(resolveCatalogueSeo(site, origin, 1, category).noindex).toBe(false);
    expect(resolveCatalogueSeo(site, origin, 1, { ...category, seo: { noindex: true } }).noindex).toBe(true);
    expect(resolveCatalogueSeo(site, origin, 1, { ...category, seo: {} }).description).toContain('每日手冲');
    expect(
      resolveSiteDefaults(siteSeoSchema.parse({ defaultOgImageUrl: '' }), 'http://localhost:7056').ogImageUrl,
    ).toBe('http://localhost:7056/brand/share.jpg');
    const withSiteOverride = siteSeoSchema.parse({
      overrides: { title: 'Site', ogImageUrl: '/images/site.jpg' },
    });
    expect(resolveAboutPageSeo(withSiteOverride, origin, { ogImageUrl: '/images/p.jpg' }).ogImageUrl).toBe(
      `${origin}/images/p.jpg`,
    );
    expect(resolveEpisodePageSeo(withSiteOverride, origin, { ...episode, id: 'ep /?' }).ogImageUrl).toBe(
      `${origin}/episodes/ep%20%2F%3F/share.jpg`,
    );
    expect(
      resolveEpisodePageSeo(site, origin, episode, { ogImageUrl: 'https://cdn.test/e.jpg' }).ogImageUrl,
    ).toBe('https://cdn.test/e.jpg');
    const clamped = resolveEpisodePageSeo(site, origin, { ...episode, summary: '很长的摘要'.repeat(30) });
    expect(clamped.description.endsWith('…')).toBe(true);
    expect(clamped.description.length).toBeLessThanOrEqual(81);
  });

  it('escapes and replaces head tags and builds PodcastSeries/PodcastEpisode/Breadcrumb JSON-LD', () => {
    const seo = resolveSiteDefaults(siteSeoSchema.parse({ defaultTitle: 'A & B <t>' }), origin);
    const tags = seoHeadTags({ ...seo, noindex: true }, origin);
    expect(tags).toContain('<title>A &amp; B &lt;t&gt;</title>');
    expect(tags).toContain('noindex, follow');
    expect(seoHeadTags({ ...seo, canonical: '' }, origin)).not.toContain('rel="canonical"');
    const html = injectSeoIntoHtml(
      '<html><head><title>Old</title><meta name="description" content="old" /></head><body></body></html>',
      { ...seo, title: 'New' },
      [{ '@type': 'PodcastSeries' }],
      origin,
    );
    expect(html.match(/<title>/g)?.length).toBe(1);
    expect(html).toContain('application/ld+json');
    expect(injectSeoIntoHtml('<html></html>', seo)).toContain('<title>');

    const personSite = siteSeoSchema.parse({
      podcastAuthor: 'Host',
      podcastAuthorType: 'Person',
      podcastAuthorUrl: 'https://author.test',
    });
    expect(podcastAuthorJsonLd(site)).toEqual({ '@type': 'Organization', name: 'his.fm' });
    expect(podcastSeriesJsonLd(origin, personSite, [category])).toMatchObject({
      '@type': 'PodcastSeries',
      author: { '@type': 'Person', name: 'Host', url: 'https://author.test' },
    });
    expect(podcastSeriesJsonLd(origin, { ...site, defaultOgImageUrl: 'images/h.webp' }).image).toBe(
      `${origin}/images/h.webp`,
    );
    expect(podcastSeriesJsonLd(origin, { ...site, defaultOgImageUrl: 'https://cdn.test/og.png' }).image).toBe(
      'https://cdn.test/og.png',
    );
    expect(podcastEpisodeJsonLd(origin, episode, site, 'https://f.no.mt/a.mp3')).toMatchObject({
      associatedMedia: { contentUrl: 'https://f.no.mt/a.mp3', duration: 'PT1M' },
      timeRequired: 'PT1M',
      image: `${origin}/episodes/1/art.jpg`,
    });
    expect(
      podcastEpisodeJsonLd(
        origin,
        { ...episode, durationSeconds: 0, publishedAt: null },
        site,
        'https://f.no.mt/a.mp3',
      ).associatedMedia,
    ).toEqual({ '@type': 'MediaObject', contentUrl: 'https://f.no.mt/a.mp3', encodingFormat: 'audio/mpeg' });
    expect(
      podcastEpisodeJsonLd(origin, { ...episode, mentions: [{ name: '散步', description: '说明' }] }, site)
        .mentions,
    ).toHaveLength(1);
    expect(breadcrumbJsonLd(origin, [{ name: '首页', path: '/' }]).itemListElement).toHaveLength(1);
    expect(episodeBreadcrumbs(origin, category, episode).itemListElement).toHaveLength(4);
  });
});
