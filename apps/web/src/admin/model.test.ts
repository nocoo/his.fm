import { type PromptSlotInput, type PromptSlotTable, promptSlotReplaceSchema } from '@his-fm/contracts';
import { describe, expect, it } from 'bun:test';
import { episodeFixture, fixture, readyFixture } from '../../tests/worker/production-fixture';
import { type Episode, projectPublicEpisode } from '../shared/episode';
import { withShareArtwork } from '../shared/episode-art';
import { resolveEpisodePublishedAt } from '../shared/production';
import { resolveSiteDefaults, siteSeoSchema } from '../shared/seo';
import type { StorageObject } from '../shared/storage';
import {
  adminBreadcrumbs,
  canDeleteLibraryEntry,
  canDeleteProduction,
  canDeleteStandaloneEpisode,
  dateLabel,
  emptyBrief,
  emptyEpisode,
  episodeSocialPreview,
  errorMessage,
  filterLibrary,
  filterStorage,
  finalMissing,
  homepageSocialPreview,
  mergeDraft,
  moveSlot,
  nextEpisodeNumberForCategory,
  productionPreviewEpisode,
  productionSections,
  programLibrary,
  promptSlotsDraftSchema,
  readBrief,
  readEpisodeForm,
  sessionDisplayName,
  sessionInitials,
  slotInputs,
  socialPlatforms,
  storageSummary,
  toLocalDateTime,
} from './model';

const toForm = (obj: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(obj)) f.set(k, v);
  return f;
};

describe('admin episode, session, navigation, prompt-slot, draft and storage models', () => {
  it('reads episode forms, formats dates/errors/sessions and builds breadcrumbs', () => {
    expect(emptyEpisode).toMatchObject({ status: 'draft', audioUrl: null, publishedAt: null });
    const valid = {
      slug: 'a-quiet-evening',
      episodeNumber: '4',
      title: '下班后的留白',
      summary: '给自己一点时间。',
      transcript: '你好。',
      lead: '',
      researchNote: '',
      credits: '',
      body: '',
      coverUrl: 'https://f.no.mt/images/episode-01.webp',
      category: 'manager-notes',
      tags: 'AI， 日常, 休息,,',
      durationMinutes: '10.5',
      audioUrl: '',
      status: 'draft',
      publishedAt: '',
    };
    expect(readEpisodeForm(toForm(valid)).data).toMatchObject({
      episodeNumber: 4,
      durationSeconds: 630,
      tags: ['AI', '日常', '休息'],
      audioUrl: null,
      featured: false,
    });
    const pubForm = toForm({
      ...valid,
      status: 'published',
      publishedAt: '2026-09-25T12:30:00+08:00',
      audioUrl: ' https://cdn.example.com/e.mp3 ',
      featured: 'on',
    });
    expect(readEpisodeForm(pubForm).data).toMatchObject({
      publishedAt: '2026-09-25T04:30:00.000Z',
      featured: true,
      audioUrl: 'https://cdn.example.com/e.mp3',
    });
    expect(readEpisodeForm(toForm({ ...valid, status: 'published' })).errors?.publishedAt).toBe(
      '发布前请填写发布时间',
    );
    expect(readEpisodeForm(new FormData()).errors).toHaveProperty('title');
    expect(readEpisodeForm(toForm({ ...valid, coverUrl: 'javascript:alert(1)' })).errors).toHaveProperty(
      'coverUrl',
    );
    expect(toLocalDateTime(null)).toBe('');
    expect(new Date(toLocalDateTime('2026-09-25T04:30:00.000Z')).getTime()).toBe(
      Date.parse('2026-09-25T04:30:00.000Z'),
    );
    expect(errorMessage(new Error('已存在'))).toBe('已存在');
    expect(errorMessage({ secret: true })).toBe('暂时无法完成操作，请稍后重试');
    expect(
      sessionDisplayName({ mode: 'access', user: { email: 'a@b', name: 'Zheng Li', avatar: null } }),
    ).toBe('Zheng Li');
    expect(sessionDisplayName({ mode: 'access', user: { email: 'a@b', name: ' ', avatar: null } })).toBe(
      'a@b',
    );
    expect(['Zheng Li', 'editor@his.fm', '', 'Solo'].map(sessionInitials)).toEqual(['ZL', 'ED', '?', 'SO']);

    expect(adminBreadcrumbs('/admin/')).toEqual([{ label: '工作室', href: '/admin' }, { label: '节目库' }]);
    expect(adminBreadcrumbs('/admin/storage').at(-1)).toEqual({ label: '资源管理' });
    expect(adminBreadcrumbs('/admin/unknown').at(-1)).toEqual({ label: '工作室' });
    expect(adminBreadcrumbs('/admin/productions/new').at(-1)).toEqual({ label: '新建节目' });
    expect(adminBreadcrumbs('/admin/episodes/saved').at(-1)).toEqual({ label: '编辑节目' });
    expect(adminBreadcrumbs('/admin/categories/new').at(-1)).toEqual({ label: '新建栏目' });
    expect(adminBreadcrumbs('/admin/categories/life').at(-1)).toEqual({ label: '编辑栏目' });
    for (const s of productionSections)
      expect(adminBreadcrumbs('/admin/productions/p', `?section=${s.id}`).at(-1)).toEqual({ label: s.label });
    expect(adminBreadcrumbs('/admin/productions/p', '?source=s1').at(-1)).toEqual({ label: '素材详情' });
    expect(adminBreadcrumbs('/admin/channel', '?scope=category:life&slot=editor').at(-2)).toEqual({
      label: '栏目提示词',
      href: '/admin/channel?scope=category%3Alife',
    });
    expect(adminBreadcrumbs('/admin/channel', '?scope=unknown').at(-1)).toEqual({ label: '频道提示词' });
  });

  it('orders/moves prompt slots, merges drafts and filters/summarizes storage', () => {
    const mk = (id: string, order: number): PromptSlotInput => ({
      id,
      order,
      title: id,
      body: id,
      enabled: true,
      mode: 'override',
    });
    const table: PromptSlotTable = {
      initialized: true,
      version: 9,
      slots: ['voice', 'editor'].map((id, i) => ({
        ...mk(id, 1 - i),
        version: 2,
        updatedAt: 'now',
        updatedBy: 'owner',
      })),
    };
    expect(slotInputs(table)).toEqual([mk('editor', 0), mk('voice', 1)]);
    const slots = [mk('voice', 20), mk('editor', 10), mk('brand', 30)];
    expect(moveSlot(slots, 'voice', -1).map((s) => s.id)).toEqual(['voice', 'editor', 'brand']);
    expect(moveSlot(slots, 'voice', 1).map((s) => s.id)).toEqual(['editor', 'brand', 'voice']);
    expect(moveSlot(slots, 'editor', -1)).toBe(slots);
    expect(moveSlot(slots, 'missing', 1)).toBe(slots);
    const oversized = { version: 0, slots: [{ ...mk('skills', 0), title: '', body: '中'.repeat(120001) }] };
    expect(promptSlotsDraftSchema.safeParse(oversized).success).toBe(true);
    expect(promptSlotReplaceSchema.safeParse(oversized).success).toBe(false);

    const src = { id: 'one', title: 'B', content: 'O' };
    const src2 = { id: 'two', title: 'S', content: 'N' };
    expect(mergeDraft({ a: '1', b: '2' }, { a: '1', b: 'd' }, { a: 'r', b: '2' })).toEqual({
      value: { a: 'r', b: 'd' },
      conflicts: [],
    });
    expect(mergeDraft({ a: '1' }, { a: 'd' }, { a: 'r' }).conflicts).toEqual(['a']);
    expect(
      mergeDraft(
        { sources: [src] },
        { sources: [{ ...src, content: 'D' }] },
        { sources: [{ ...src, title: 'R' }, src2] },
      ),
    ).toEqual({ value: { sources: [{ ...src, title: 'R', content: 'D' }, src2] }, conflicts: [] });
    expect(mergeDraft({ sources: [src] }, { sources: [src] }, { sources: [] }).value.sources).toEqual([]);
    expect(
      mergeDraft({ sources: [src] }, { sources: [{ ...src, content: 'D' }] }, { sources: [] }).conflicts,
    ).toEqual(['sources']);
    expect(
      mergeDraft({ sources: [src] }, { sources: [] }, { sources: [{ ...src, content: 'R' }] }).conflicts,
    ).toEqual(['sources']);
    expect(mergeDraft({ sources: [] }, { sources: [src] }, { sources: [] }).value.sources).toEqual([src]);

    const obj: StorageObject = {
      key: 'c.webp',
      version: 'v1',
      size: 1024,
      uploaded: '2026-01-01',
      contentType: 'image/webp',
      kind: 'image',
      state: 'referenced',
      reasons: ['晚饭'],
    };
    const list: StorageObject[] = [
      obj,
      { ...obj, key: 'old.wav', size: 8192, uploaded: '2025-01-01', kind: 'audio', state: 'unused' },
      { ...obj, key: 'm.mp4', size: 8192, uploaded: '2026-09-01', kind: 'video', state: 'unused' },
    ];
    expect(storageSummary(list)).toEqual({
      bytes: 17408,
      count: 3,
      unusedBytes: 16384,
      unusedCount: 2,
      mediaBytes: 16384,
    });
    expect(filterStorage(list, '晚饭', 'audio', 'unused', 'size').map((o) => o.key)).toEqual(['old.wav']);
    expect(filterStorage(list, '', 'all', 'all', 'oldest')[0].key).toBe('old.wav');
    expect(filterStorage(list, '', 'all', 'all', 'newest')[0].key).toBe('m.mp4');
    expect(filterStorage(list, '', 'all', 'all', 'size')[0].key).toBe('m.mp4');
  });
});

describe('production workflow, unified library and social preview models', () => {
  it('validates briefs, readiness, delete policies, numbering and library sorting/filtering', () => {
    const valid = {
      title: ' 真实对话 ',
      slug: 'real-talk',
      episodeNumber: '7',
      category: 'life',
      durationMinutes: '12',
      intent: '边界',
      tags: '生活， 工作, ,日常',
    };
    expect(readBrief(toForm(valid), [], { title: 'SEO' }).data).toMatchObject({
      ...emptyBrief('life', 7),
      title: '真实对话',
      slug: 'real-talk',
      targetDurationSeconds: 720,
      intent: '边界',
      tags: ['生活', '工作', '日常'],
      seo: { title: 'SEO' },
    });
    expect(readBrief(new FormData(), []).data).toBeNull();
    expect(readBrief(toForm(valid), [], { ogImageUrl: 'javascript:alert(1)' }).data).toBeNull();
    expect(finalMissing(fixture())).toEqual([
      '摘要',
      '本期听点（至少三条）',
      '当前版本封面',
      '当前版本完整音频',
    ]);
    expect(finalMissing(readyFixture())).toEqual([]);
    expect(finalMissing(readyFixture({ scriptVersion: 2 }))).toEqual(['当前版本封面', '当前版本完整音频']);
    const ready = readyFixture();
    if (!ready.assets.audio) throw new Error('missing audio');
    expect(
      finalMissing(
        readyFixture({ assets: { ...ready.assets, audio: { ...ready.assets.audio, durationSeconds: 0 } } }),
      ),
    ).toEqual(['当前版本完整音频']);
    expect(dateLabel(null)).toBe('尚无记录');
    expect(dateLabel('2026-09-25T00:00:00Z')).toContain('2026');

    expect(
      nextEpisodeNumberForCategory(
        'life',
        [fixture({ id: 'p1', episodeNumber: 4 })],
        [episodeFixture({ episodeNumber: 6 })],
      ),
    ).toBe(7);
    expect(nextEpisodeNumberForCategory('life', [fixture({ id: 'p1', episodeNumber: 4 })], [], 'p1')).toBe(1);
    expect(canDeleteProduction(ready)).toBe(true);
    expect(canDeleteProduction(ready, episodeFixture())).toBe(false);
    expect(canDeleteProduction({ ...ready, publications: [{} as never] })).toBe(false);
    expect(canDeleteStandaloneEpisode({ sourceProductionId: null } as Episode)).toBe(true);
    expect(canDeleteStandaloneEpisode({ sourceProductionId: 'p1' } as Episode)).toBe(false);

    const p = fixture({ id: 'p1', updatedAt: '2026-09-25T00:00:00Z' });
    const snap = episodeFixture({
      id: 's1',
      sourceProductionId: 'p1',
      status: 'published',
      publishedAt: '2026-09-25T00:00:00Z',
    });
    const orphan = episodeFixture({
      id: 'o1',
      sourceProductionId: 'missing',
      status: 'draft',
      updatedAt: '2026-09-26T00:00:00Z',
    });
    const pubA = episodeFixture({
      id: 'a',
      episodeNumber: 4,
      status: 'published',
      publishedAt: '2026-09-20T00:00:00Z',
      updatedAt: '2026-09-21T00:00:00Z',
      tags: ['KEY'],
    });
    const pubB = episodeFixture({
      id: 'b',
      episodeNumber: 4,
      status: 'published',
      publishedAt: '2026-09-20T00:00:00Z',
      updatedAt: '2026-09-22T00:00:00Z',
    });
    const rows = programLibrary(
      [p, readyFixture({ id: 'r1', updatedAt: '2026-09-27T00:00:00Z' })],
      [snap, orphan, pubA, pubB],
    );
    expect(rows.map((r) => r.id)).toEqual([
      'production:r1',
      'episode:o1',
      'production:p1',
      'episode:b',
      'episode:a',
    ]);
    expect(rows[1].href).toBe('/admin/productions/missing');
    expect(canDeleteLibraryEntry(rows[0])).toBe(true);
    expect(canDeleteLibraryEntry(rows[2])).toBe(false);
    expect(filterLibrary(rows, ' key ', 'published', 'life').map((r) => r.id)).toEqual(['episode:a']);
    expect(resolveEpisodePublishedAt([])).toBeNull();
    expect(
      resolveEpisodePublishedAt([
        { platform: 'xiaoyuzhou', publishedAt: '2026-06-01T00:00:00Z' },
        { platform: 'site', publishedAt: '2026-03-01T00:00:00Z' },
      ]),
    ).toBe('2026-03-01T00:00:00Z');
  });

  it('builds episode, homepage and production social previews for all 8 platforms', async () => {
    const origin = 'https://his.fm';
    const site = siteSeoSchema.parse({});
    const now = Date.parse('2026-10-18T00:00:00Z');
    const ep: Episode = {
      ...productionPreviewEpisode(readyFixture()),
      status: 'published',
      publishedAt: '2026-10-17T00:00:00Z',
    };
    const res = await episodeSocialPreview(site, origin, ep, '生活', ep, now);
    expect(res.imageAvailable).toBe(true);
    expect(res.seo).toEqual(
      (await withShareArtwork(projectPublicEpisode(ep, origin, { site, categoryName: '生活' }), origin))
        .pageSeo,
    );
    for (const saved of [
      undefined,
      { ...ep, status: 'draft' as const },
      { ...ep, publishedAt: '2026-10-19T00:00:00Z' },
      { ...ep, coverUrl: '/images/old.jpg' },
    ]) {
      expect((await episodeSocialPreview(site, origin, ep, '生活', saved, now)).imageAvailable).toBe(false);
    }
    const savedSite = siteSeoSchema.parse({ defaultOgImageUrl: '' });
    expect(homepageSocialPreview({ ...savedSite, defaultTitle: '新' }, savedSite, origin)).toEqual({
      seo: resolveSiteDefaults({ ...savedSite, defaultTitle: '新' }, origin),
      siteName: savedSite.siteName,
      imageAvailable: true,
    });
    expect(homepageSocialPreview(savedSite, null, origin).imageAvailable).toBe(false);
    expect(productionPreviewEpisode(fixture({ mentions: undefined, seo: undefined }))).toMatchObject({
      coverUrl: '',
      audioUrl: null,
      mentions: [],
      seo: {},
    });
    expect(socialPlatforms).toHaveLength(8);
  });
});
