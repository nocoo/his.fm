import { describe, expect, it } from 'vitest';
import {
  episodeSocialPreview,
  homepageSocialPreview,
  productionPreviewEpisode,
  socialPlatforms,
} from '../src/admin/seo/social-preview.model';
import { type Episode, projectPublicEpisode } from '../src/shared/episode';
import { withShareArtwork } from '../src/shared/episode-art';
import { siteSeoSchema } from '../src/shared/seo';
import { resolveSiteDefaults } from '../src/shared/seo-resolve';
import { fixture, readyFixture } from './worker/production-fixture';

const origin = 'https://his.fm';
const site = siteSeoSchema.parse({});
const now = Date.parse('2026-10-18T00:00:00Z');
const episode: Episode = {
  ...productionPreviewEpisode(readyFixture()),
  status: 'published',
  publishedAt: '2026-10-17T00:00:00Z',
};

describe('social preview metadata', () => {
  it('resolves episode, homepage and production previews with saved-image guards and 8 platforms', async () => {
    const res = await episodeSocialPreview(site, origin, episode, '生活', episode, now);
    expect(res.seo).toEqual(
      (await withShareArtwork(projectPublicEpisode(episode, origin, { site, categoryName: '生活' }), origin))
        .pageSeo,
    );
    expect(res).toMatchObject({
      imageAvailable: true,
      siteName: site.siteName,
      seo: {
        title: `${episode.title} · his.fm`,
        canonical: `${origin}/episodes/life/dinner-before-the-prompt`,
        ogImageUrl: expect.stringMatching(
          /^https:\/\/his\.fm\/episodes\/production-test\/share\.jpg\?v=[a-f0-9]{64}$/,
        ),
      },
    });

    const customSite = siteSeoSchema.parse({
      siteName: '慢慢来',
      defaultOgImageUrl: 'https://example.com/site.jpg',
      overrides: { title: '全站标题', description: '全站摘要', ogImageUrl: '/brand/override.jpg' },
    });
    const enc = await episodeSocialPreview(customSite, origin, { ...episode, id: 'record / 中文' }, '生活');
    expect(enc).toMatchObject({ siteName: '慢慢来', seo: { title: '全站标题', description: '全站摘要' } });
    expect(enc.seo.ogImageUrl).toContain(`${origin}/episodes/record%20%2F%20%E4%B8%AD%E6%96%87/share.jpg?v=`);

    const over = {
      ...episode,
      seo: { title: '本期', description: '摘要', ogImageUrl: '/media/c.jpg', noindex: true },
    };
    expect(await episodeSocialPreview(customSite, origin, over, '生活', over, now)).toMatchObject({
      imageAvailable: true,
      seo: { title: '本期', ogImageUrl: `${origin}/media/c.jpg`, noindex: true },
    });

    for (const saved of [
      undefined,
      { ...episode, status: 'draft' as const },
      { ...episode, publishedAt: null },
      { ...episode, publishedAt: 'invalid' },
      { ...episode, publishedAt: '2026-10-19T00:00:00Z' },
      { ...episode, id: 'other' },
      { ...episode, coverUrl: '/images/old.jpg' },
      { ...episode, seo: { ogImageUrl: '/images/old.jpg' } },
    ])
      expect((await episodeSocialPreview(site, origin, episode, '生活', saved, now)).imageAvailable).toBe(
        false,
      );
    expect((await episodeSocialPreview(site, origin, episode, '生活', episode)).imageAvailable).toBe(true);
    const boundary = { ...episode, publishedAt: new Date(now).toISOString() };
    expect((await episodeSocialPreview(site, origin, boundary, '生活', boundary, now)).imageAvailable).toBe(
      true,
    );

    const draftEdit = { ...episode, title: '修改中', slug: 'new-slug' };
    const edited = await episodeSocialPreview(site, origin, draftEdit, '生活', episode, now);
    expect(edited).toMatchObject({
      imageAvailable: true,
      seo: { title: expect.stringContaining('修改中'), canonical: expect.stringContaining('/new-slug') },
    });

    const savedSite = siteSeoSchema.parse({ defaultOgImageUrl: '' });
    const draftSite = { ...savedSite, defaultTitle: '新首页' };
    expect(homepageSocialPreview(draftSite, savedSite, origin)).toEqual({
      seo: resolveSiteDefaults(draftSite, origin),
      siteName: savedSite.siteName,
      imageAvailable: true,
    });
    expect(homepageSocialPreview(draftSite, null, origin).imageAvailable).toBe(false);
    expect(
      homepageSocialPreview({ ...draftSite, defaultOgImageUrl: '/images/new.jpg' }, savedSite, origin)
        .imageAvailable,
    ).toBe(false);
    expect(
      homepageSocialPreview({ ...draftSite, overrides: { ogImageUrl: '/images/c.jpg' } }, savedSite, origin)
        .seo.ogImageUrl,
    ).toBe(`${origin}/images/c.jpg`);

    expect(productionPreviewEpisode(fixture({ mentions: undefined, seo: undefined }))).toMatchObject({
      id: 'production-test',
      coverUrl: '',
      audioUrl: null,
      mentions: [],
      seo: {},
      status: 'draft',
    });
    const ready = productionPreviewEpisode(readyFixture({ seo: { title: '制作' } }));
    expect(ready).toMatchObject({ seo: { title: '制作' }, durationSeconds: 600 });
    expect((await episodeSocialPreview(site, origin, ready, '生活', ready, now)).imageAvailable).toBe(false);
    expect(socialPlatforms.map((p) => p.id)).toEqual([
      'x',
      'facebook',
      'linkedin',
      'wechat',
      'slack',
      'discord',
      'imessage',
      'telegram',
    ]);
  });
});
