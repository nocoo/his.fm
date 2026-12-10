import {
  orderedPromptSlots,
  type PromptSlotInput,
  type PromptSlotTable,
  promptSlotInputSchema,
} from '@his-fm/contracts';
import { z } from 'zod';
import {
  compareEpisodesByPublished,
  compareTimestampDesc,
  type Episode,
  type EpisodeInput,
  episodeInputSchema,
  projectPublicEpisode,
} from '../shared/episode';
import { withShareArtwork } from '../shared/episode-art';
import {
  briefSchema,
  type Production,
  type ProductionAction,
  type ProductionBrief,
  productionAudioMaxDurationSeconds,
  resolveEpisodePublishedAt,
} from '../shared/production';
import { resolveSiteDefaults, type SeoOverride, type SiteSeo } from '../shared/seo';
import type { StorageObject } from '../shared/storage';
import type { Session } from './service';

export const emptyEpisode: EpisodeInput = {
  slug: '',
  episodeNumber: 1,
  title: '',
  summary: '',
  transcript: '',
  lead: '',
  researchNote: '',
  credits: '',
  body: '',
  topics: [],
  coverUrl: 'https://f.no.mt/images/episode-01.webp',
  category: 'manager-notes',
  tags: [],
  durationSeconds: 600,
  audioUrl: null,
  status: 'draft',
  featured: false,
  publishedAt: null,
  mentions: [],
  seo: {},
};

export function toLocalDateTime(value: string | null): string {
  if (!value) return '';
  const date = new Date(value);
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

const parseTags = (raw: string) =>
  raw
    .split(/[,，]/)
    .map((t) => t.trim())
    .filter(Boolean);

export function readEpisodeForm(form: FormData) {
  const text = (k: string) => String(form.get(k) ?? '');
  const dateText = text('publishedAt');
  const date = new Date(dateText);
  const parsed = episodeInputSchema.safeParse({
    slug: text('slug'),
    episodeNumber: Number(text('episodeNumber')),
    title: text('title'),
    summary: text('summary'),
    transcript: text('transcript'),
    lead: text('lead'),
    researchNote: text('researchNote'),
    credits: text('credits'),
    body: text('body'),
    coverUrl: text('coverUrl'),
    category: text('category'),
    tags: parseTags(text('tags')),
    durationSeconds: Math.round(Number(text('durationMinutes')) * 60),
    audioUrl: text('audioUrl').trim() || null,
    status: text('status'),
    featured: form.get('featured') === 'on',
    publishedAt: dateText && Number.isFinite(date.getTime()) ? date.toISOString() : dateText || null,
  });
  if (parsed.success) return { data: parsed.data, errors: null };
  return {
    data: null,
    errors: Object.fromEntries(parsed.error.issues.map((i) => [String(i.path[0]), i.message])),
  };
}

export const errorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : '暂时无法完成操作，请稍后重试';

export const sessionDisplayName = (session: Session): string =>
  session.user.name?.trim() || session.user.email;

export function sessionInitials(label: string): string {
  const trimmed = label.trim();
  if (!trimmed) return '?';
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  return (trimmed.includes('@') ? trimmed.split('@')[0] : trimmed).slice(0, 2).toUpperCase();
}

export const productionSections = [
  { id: 'metadata', label: '资料与素材' },
  { id: 'manuscript', label: '逐字稿' },
  { id: 'assets', label: '封面与音频' },
  { id: 'publication', label: '发布' },
] as const;

const ADMIN_PAGES: Record<string, string> = {
  '/admin/categories': '栏目管理',
  '/admin/channel': '提示词',
  '/admin/bumpers': '贴片库',
  '/admin/appearance': '品牌外观',
  '/admin/seo': '搜索与分享',
  '/admin/voice-preview': '音色预览',
  '/admin/connections': '连接管理',
  '/admin/storage': '资源管理',
};

export function adminBreadcrumbs(pathname: string, search = ''): { label: string; href?: string }[] {
  const path = pathname.replace(/\/+$/, '');
  const query = new URLSearchParams(search);
  const studio = { label: '工作室', href: '/admin' };
  const library = { label: '节目库', href: '/admin' };
  if (path === '/admin') return [studio, { label: '节目库' }];
  if (path === '/admin/productions/new' || path === '/admin/episodes/new')
    return [library, { label: '新建节目' }];
  if (path.startsWith('/admin/productions/')) {
    const detail = { label: '节目详情', href: path };
    if (query.has('source'))
      return [
        library,
        detail,
        { label: '资料与素材', href: `${path}?section=metadata` },
        { label: '素材详情' },
      ];
    const sec = productionSections.find((i) => i.id === query.get('section')) ?? productionSections[0];
    return [library, detail, { label: sec.label }];
  }
  if (path.startsWith('/admin/episodes/')) return [library, { label: '编辑节目' }];
  if (path.startsWith('/admin/categories/'))
    return [
      studio,
      { label: '栏目管理', href: '/admin/categories' },
      { label: path.endsWith('/new') ? '新建栏目' : '编辑栏目' },
    ];
  if (path === '/admin/channel' && (query.has('scope') || query.has('slot'))) {
    const req = query.get('scope') ?? 'channel';
    const scope = req.startsWith('category:') ? req : 'channel';
    const label = scope === 'channel' ? '频道提示词' : '栏目提示词';
    const base = [studio, { label: '提示词', href: path }];
    return query.has('slot')
      ? [...base, { label, href: `${path}?${new URLSearchParams({ scope })}` }, { label: '提示词槽位' }]
      : [...base, { label }];
  }
  return [studio, { label: ADMIN_PAGES[path] ?? '工作室' }];
}

export const promptSlotsDraftSchema = z.object({
  version: z.number().int().min(0),
  slots: z.array(promptSlotInputSchema.extend({ title: z.string(), body: z.string() })).max(64),
});

export function slotInputs(table: PromptSlotTable): PromptSlotInput[] {
  return orderedPromptSlots(table.slots).map(({ id, title, body, order, enabled, mode }) => ({
    id,
    title,
    body,
    order,
    enabled,
    mode,
  }));
}

export function moveSlot(slots: PromptSlotInput[], id: string, direction: -1 | 1): PromptSlotInput[] {
  const next = orderedPromptSlots(slots);
  const i = next.findIndex((s) => s.id === id);
  const t = i + direction;
  if (i < 0 || t < 0 || t >= next.length) return slots;
  [next[i], next[t]] = [next[t], next[i]];
  return next.map((s, order) => ({ ...s, order }));
}

export const storageStateLabels: Record<StorageObject['state'], string> = {
  referenced: '使用中',
  protected: '受保护',
  recent: '保留期',
  unused: '可清理',
};

export function storageSummary(objects: StorageObject[]) {
  return objects.reduce(
    (s, o) => ({
      bytes: s.bytes + o.size,
      count: s.count + 1,
      unusedBytes: s.unusedBytes + (o.state === 'unused' ? o.size : 0),
      unusedCount: s.unusedCount + (o.state === 'unused' ? 1 : 0),
      mediaBytes: s.mediaBytes + (o.kind === 'audio' || o.kind === 'video' ? o.size : 0),
    }),
    { bytes: 0, count: 0, unusedBytes: 0, unusedCount: 0, mediaBytes: 0 },
  );
}

export function filterStorage(
  objects: StorageObject[],
  query: string,
  kind: string,
  state: string,
  sort: string,
) {
  const search = query.trim().toLocaleLowerCase();
  return objects
    .filter(
      (o) =>
        (kind === 'all' || o.kind === kind) &&
        (state === 'all' || o.state === state) &&
        `${o.key} ${o.reasons.join(' ')}`.toLocaleLowerCase().includes(search),
    )
    .sort((a, b) =>
      sort === 'oldest'
        ? a.uploaded.localeCompare(b.uploaded)
        : sort === 'newest'
          ? b.uploaded.localeCompare(a.uploaded)
          : b.size - a.size || a.key.localeCompare(b.key),
    );
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function mergeDraft<T extends Record<string, unknown>>(base: T, draft: T, incoming: T) {
  const value = { ...draft };
  const conflicts: (keyof T)[] = [];
  for (const key of Object.keys(incoming) as (keyof T)[]) {
    if (
      key === 'sources' &&
      Array.isArray(base[key]) &&
      Array.isArray(draft[key]) &&
      Array.isArray(incoming[key])
    ) {
      const merged = mergeSources(base[key], draft[key], incoming[key]);
      value[key] = merged.value as T[keyof T];
      if (merged.conflict) conflicts.push(key);
    } else if (sameJson(draft[key], base[key])) value[key] = incoming[key];
    else if (!sameJson(incoming[key], base[key]) && !sameJson(draft[key], incoming[key])) conflicts.push(key);
  }
  return { value, conflicts };
}

function mergeSources(base: { id: string }[], draft: { id: string }[], incoming: { id: string }[]) {
  let conflict = false;
  const value = draft.flatMap((src) => {
    const before = base.find((i) => i.id === src.id);
    const after = incoming.find((i) => i.id === src.id);
    if (!before) return [src];
    if (!after) {
      if (sameJson(src, before)) return [];
      conflict = true;
      return [src];
    }
    const merged = mergeDraft(before, src, after);
    conflict ||= merged.conflicts.length > 0;
    return [merged.value];
  });
  for (const src of incoming) {
    const before = base.find((i) => i.id === src.id);
    if (!before && !value.some((i) => i.id === src.id)) value.push(src);
    else if (before && !draft.some((i) => i.id === src.id) && !sameJson(before, src)) conflict = true;
  }
  return { value, conflict };
}

export function nextEpisodeNumberForCategory(
  category: string,
  productions: Production[],
  episodes: Episode[],
  excludeProductionId?: string,
): number {
  const nums = [
    ...productions
      .filter((p) => p.category === category && p.id !== excludeProductionId)
      .map((p) => p.episodeNumber),
    ...episodes.filter((e) => e.category === category).map((e) => e.episodeNumber),
  ];
  return (nums.length ? Math.max(...nums) : 0) + 1;
}

export const emptyBrief = (categoryId: string, episodeNumber = 1): ProductionBrief => ({
  title: '',
  slug: '',
  episodeNumber,
  category: categoryId,
  tags: [],
  targetDurationSeconds: 600,
  sources: [],
  intent: '',
  mentions: [],
});

export const actionLabels: Record<ProductionAction['action'], string> = {
  submit_brief: '选题准备就绪',
  approve_brief: '标记选题完成',
  revise_brief: '继续调整选题',
  submit_script: '逐字稿准备就绪',
  approve_script: '标记逐字稿完成',
  revise_script: '继续修改逐字稿',
  submit_final: '标记成品制作完成',
  approve_final: '标记最终检查完成',
  revise_assets: '继续调整成品',
  reopen_brief: '重新修改选题',
  reopen_script: '重新修改逐字稿',
  reopen_assets: '重新制作素材',
};

export function readBrief(form: FormData, sources: ProductionBrief['sources'], seo?: SeoOverride) {
  const text = (k: string) => String(form.get(k) ?? '');
  const result = briefSchema.safeParse({
    title: text('title'),
    slug: text('slug'),
    episodeNumber: Number(text('episodeNumber')),
    category: text('category'),
    tags: parseTags(text('tags')),
    targetDurationSeconds: Number(text('durationMinutes')) * 60,
    sources,
    intent: text('intent'),
    ...(seo === undefined ? {} : { seo }),
  });
  return result.success
    ? { data: result.data, error: '' }
    : {
        data: null,
        error:
          '请检查必填字段、链接格式和长度。标题最多 160 字；素材链接必须使用 HTTPS；标签最多 10 个，每个最多 30 字；分享图需使用 HTTPS 或站内图片、媒体路径。',
      };
}

export function finalMissing(production: Production): string[] {
  const missing: string[] = [];
  if (!production.summary.trim()) missing.push('摘要');
  if (production.topics.length < 3) missing.push('本期听点（至少三条）');
  if (!production.assets.cover || production.assets.cover.scriptVersion !== production.scriptVersion)
    missing.push('当前版本封面');
  const audio = production.assets.audio;
  const dur = audio?.durationSeconds ?? 0;
  if (
    !audio ||
    audio.scriptVersion !== production.scriptVersion ||
    !Number.isFinite(dur) ||
    dur <= 0 ||
    dur > productionAudioMaxDurationSeconds
  )
    missing.push('当前版本完整音频');
  return missing;
}

export const dateLabel = (value: string | null) =>
  value ? new Date(value).toLocaleString('zh-CN', { dateStyle: 'short', timeStyle: 'short' }) : '尚无记录';

export type LibraryEntry = {
  id: string;
  title: string;
  episodeNumber: number;
  category: string;
  summary: string;
  tags: string[];
  coverUrl: string | null;
  audioUrl: string | null;
  status: 'draft' | 'ready' | 'published';
  publishedAt: string | null;
  updatedAt: string;
  href: string;
  production?: Production;
  episode?: Episode;
  snapshot?: Episode;
};

function compareLibraryEntries(l: LibraryEntry, r: LibraryEntry): number {
  const lp = l.status === 'published';
  const rp = r.status === 'published';
  if (lp !== rp) return lp ? 1 : -1;
  return lp
    ? compareEpisodesByPublished(l, r) || compareTimestampDesc(l.updatedAt, r.updatedAt)
    : compareTimestampDesc(l.updatedAt, r.updatedAt) || r.episodeNumber - l.episodeNumber;
}

export function programLibrary(productions: Production[], episodes: Episode[]): LibraryEntry[] {
  const ids = new Set(productions.map((p) => p.id));
  return [
    ...productions.map((p): LibraryEntry => {
      const snapshot = episodes.find((e) => e.sourceProductionId === p.id);
      return {
        id: `production:${p.id}`,
        title: p.title,
        episodeNumber: p.episodeNumber,
        category: p.category,
        summary: p.summary || p.intent,
        tags: p.tags,
        coverUrl: p.assets.cover?.url ?? null,
        audioUrl: p.assets.audio?.url ?? null,
        status:
          snapshot?.status === 'published' || p.publications.length > 0
            ? 'published'
            : p.stage === 'ready'
              ? 'ready'
              : 'draft',
        publishedAt: snapshot?.publishedAt ?? resolveEpisodePublishedAt(p.publications),
        updatedAt: p.updatedAt,
        href: `/admin/productions/${p.id}`,
        production: p,
        snapshot,
      };
    }),
    ...episodes
      .filter((e) => !e.sourceProductionId || !ids.has(e.sourceProductionId))
      .map(
        (e): LibraryEntry => ({
          id: `episode:${e.id}`,
          title: e.title,
          episodeNumber: e.episodeNumber,
          category: e.category,
          summary: e.summary,
          tags: e.tags,
          coverUrl: e.coverUrl,
          audioUrl: e.audioUrl,
          status: e.status,
          publishedAt: e.publishedAt,
          updatedAt: e.updatedAt,
          href: e.sourceProductionId
            ? `/admin/productions/${e.sourceProductionId}`
            : `/admin/episodes/${e.id}`,
          episode: e,
        }),
      ),
  ].sort(compareLibraryEntries);
}

export const productionHasPublicationHistory = (p: Production): boolean =>
  p.publications.length > 0 || p.events.some((e) => e.action.includes('publication:'));

export const canDeleteProduction = (p: Production, linkedSnapshot?: Episode | null): boolean =>
  !productionHasPublicationHistory(p) && !linkedSnapshot;

export const canDeleteStandaloneEpisode = (ep: Episode): boolean => !ep.sourceProductionId;

export const canDeleteLibraryEntry = (row: LibraryEntry): boolean =>
  !row.snapshot &&
  !row.episode?.sourceProductionId &&
  (!row.production || !productionHasPublicationHistory(row.production));

export function filterLibrary(rows: LibraryEntry[], query: string, status: string, category: string) {
  const search = query.trim().toLocaleLowerCase();
  return rows.filter(
    (r) =>
      (status === 'all' || r.status === status) &&
      (category === 'all' || r.category === category) &&
      `${r.title} ${r.summary} ${r.tags.join(' ')}`.toLocaleLowerCase().includes(search),
  );
}

export const socialPlatforms = [
  { id: 'x', label: 'X / Twitter' },
  { id: 'facebook', label: 'Facebook' },
  { id: 'linkedin', label: 'LinkedIn' },
  { id: 'wechat', label: '微信聊天' },
  { id: 'slack', label: 'Slack' },
  { id: 'discord', label: 'Discord' },
  { id: 'imessage', label: 'iMessage' },
  { id: 'telegram', label: 'Telegram' },
] as const;
export type SocialPlatform = (typeof socialPlatforms)[number]['id'];

export async function episodeSocialPreview(
  site: SiteSeo,
  origin: string,
  episode: Episode,
  categoryName: string,
  saved?: Episode,
  now = Date.now(),
) {
  const { pageSeo: seo } = await withShareArtwork(
    projectPublicEpisode(episode, origin, { site, categoryName }),
    origin,
  );
  const imageAvailable = Boolean(
    saved?.status === 'published' &&
      (saved.publishedAt ? Date.parse(saved.publishedAt) : Number.NaN) <= now &&
      saved.id === episode.id &&
      saved.coverUrl === episode.coverUrl &&
      saved.seo.ogImageUrl === episode.seo.ogImageUrl,
  );
  return { seo, siteName: site.siteName, imageAvailable };
}

export function homepageSocialPreview(site: SiteSeo, saved: SiteSeo | null, origin: string) {
  const seo = resolveSiteDefaults(site, origin);
  return {
    seo,
    siteName: site.siteName,
    imageAvailable: saved !== null && resolveSiteDefaults(saved, origin).ogImageUrl === seo.ogImageUrl,
  };
}

export function productionPreviewEpisode(p: Production): Episode {
  return {
    id: p.id,
    sourceProductionId: p.id,
    version: p.version,
    title: p.title,
    slug: p.slug,
    episodeNumber: p.episodeNumber,
    category: p.category,
    summary: p.summary,
    transcript: p.transcript,
    topics: p.topics,
    lead: p.lead,
    researchNote: p.researchNote,
    credits: p.credits,
    body: p.body,
    tags: p.tags,
    mentions: p.mentions ?? [],
    seo: p.seo ?? {},
    coverUrl: p.assets.cover?.url ?? '',
    audioUrl: p.assets.audio?.url ?? null,
    durationSeconds: p.assets.audio?.durationSeconds ?? 0,
    featured: false,
    status: 'draft',
    publishedAt: null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  };
}
