import { z } from 'zod';
import { categoryIdSchema } from './category';
import { httpsUrlSchema, mediaUrlSchema, type SeoOverride, seoOverrideSchema } from './primitives';
import {
  type ResolvedPageSeo,
  resolveEpisodePageSeo,
  resolveSiteDefaults,
  type SiteSeo,
  siteSeoSchema,
} from './seo';

const mediaUrl = mediaUrlSchema(false);

export const mentionSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  description: z.string().trim().min(1).max(500),
  url: httpsUrlSchema('链接需使用 http 或 https', true).optional(),
});
export const mentionsSchema = z.array(mentionSchema).max(50);
export type Mention = z.infer<typeof mentionSchema>;

export const episodeTopicSchema = z.strictObject({
  title: z.string().trim().min(1).max(120),
  detail: z.string().trim().max(2000).default(''),
  sourceUrls: z.array(httpsUrlSchema('来源链接需使用 HTTPS 地址')).max(8).default([]),
});
export const episodeTopicsSchema = z.array(episodeTopicSchema).max(30);
export type EpisodeTopic = z.infer<typeof episodeTopicSchema>;

const episodeBodySchema = z.strictObject({
  slug: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, '链接名称仅允许小写字母、数字和连字符'),
  episodeNumber: z.number().int().min(1).max(99999),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(2000),
  transcript: z.string().max(100000),
  lead: z.string().max(4000).default(''),
  researchNote: z.string().max(4000).default(''),
  credits: z.string().max(4000).default(''),
  body: z.string().max(20000).default(''),
  topics: episodeTopicsSchema.default([]),
  coverUrl: mediaUrl,
  category: categoryIdSchema,
  tags: z.array(z.string().trim().min(1).max(30)).max(10),
  mentions: mentionsSchema.default([]),
  seo: seoOverrideSchema.default({}),
  durationSeconds: z.number().int().min(0).max(43200),
  audioUrl: mediaUrl.nullable(),
  status: z.enum(['draft', 'published']),
  featured: z.boolean(),
  publishedAt: z.iso
    .datetime({ offset: true })
    .transform((value) => new Date(value).toISOString())
    .nullable(),
});

const publishedAtRule: [
  (ep: { status: 'draft' | 'published'; publishedAt: string | null }) => boolean,
  { message: string; path: string[] },
] = [
  (ep) => ep.status !== 'published' || ep.publishedAt !== null,
  { message: '发布前请填写发布时间', path: ['publishedAt'] },
];

export const episodeInputSchema = episodeBodySchema.refine(...publishedAtRule);
export type EpisodeInput = z.infer<typeof episodeInputSchema>;
export const episodeCreateSchema = episodeBodySchema
  .extend({ episodeNumber: episodeBodySchema.shape.episodeNumber.optional() })
  .refine(...publishedAtRule);
export type EpisodeCreateInput = z.infer<typeof episodeCreateSchema>;
/** Updates keep omitted mention/topic lists so prose-only clients cannot erase them. */
export const episodeUpdateSchema = episodeBodySchema
  .extend({
    version: z.number().int().positive(),
    mentions: episodeBodySchema.shape.mentions.removeDefault().optional(),
    topics: episodeBodySchema.shape.topics.removeDefault().optional(),
  })
  .refine(...publishedAtRule);
export const episodeDisplaySchema = z.strictObject({
  version: z.number().int().positive(),
  featured: z.boolean(),
});

export type Episode = EpisodeInput & {
  id: string;
  version: number;
  sourceProductionId?: string | null;
  seo: SeoOverride;
  createdAt: string;
  updatedAt: string;
};

/** Public catalogue and pages never include the full transcript or raw SEO overrides. */
export type PublicEpisode = Omit<Episode, 'transcript' | 'seo'> & {
  canonical: string;
  pageSeo: ResolvedPageSeo;
};

export type PublicEpisodeSummary = Pick<
  PublicEpisode,
  | 'id'
  | 'version'
  | 'slug'
  | 'episodeNumber'
  | 'title'
  | 'summary'
  | 'coverUrl'
  | 'category'
  | 'tags'
  | 'durationSeconds'
  | 'audioUrl'
  | 'featured'
  | 'publishedAt'
>;

export const formatEpisodeNumber = (episodeNumber: number): string =>
  `EP.${String(episodeNumber).padStart(2, '0')}`;
export const formatEpisodeLabel = (categoryName: string, episodeNumber: number): string =>
  `${categoryName} ${formatEpisodeNumber(episodeNumber)}`;
export const episodePublicPath = (categoryId: string, slug: string) => `/episodes/${categoryId}/${slug}`;
export const episodeCanonicalUrl = (origin: string, episode: Pick<PublicEpisode, 'category' | 'slug'>) =>
  `${origin}${episodePublicPath(episode.category, episode.slug)}`;
export const categoryPublicPath = (categoryId: string) =>
  `/episodes?category=${encodeURIComponent(categoryId)}`;
export const categoryFeedPath = (categoryId: string) => `/feeds/${categoryId}.xml`;

export function projectPublicEpisodeSummary(ep: Episode): PublicEpisodeSummary {
  const {
    id,
    version,
    slug,
    episodeNumber,
    title,
    summary,
    coverUrl,
    category,
    tags,
    durationSeconds,
    audioUrl,
    featured,
    publishedAt,
  } = ep;
  return {
    id,
    version,
    slug,
    episodeNumber,
    title,
    summary,
    coverUrl,
    category,
    tags,
    durationSeconds,
    audioUrl,
    featured,
    publishedAt,
  };
}

export function projectPublicEpisode(
  episode: Episode,
  origin: string,
  context?: { site?: SiteSeo; categoryName?: string },
): PublicEpisode {
  const { transcript: _transcript, seo, ...pub } = episode;
  const base = { ...pub, canonical: episodeCanonicalUrl(origin, episode) };
  const site = context?.site ?? siteSeoSchema.parse({});
  const shell = { ...base, pageSeo: resolveSiteDefaults(site, origin) } as PublicEpisode;
  return { ...base, pageSeo: resolveEpisodePageSeo(site, origin, shell, seo) };
}

export function compareTimestampDesc(
  left: string | null | undefined,
  right: string | null | undefined,
): number {
  const l = left ? Date.parse(left) : Number.NaN;
  const r = right ? Date.parse(right) : Number.NaN;
  if (Number.isFinite(l) && Number.isFinite(r)) return r - l;
  return Number.isFinite(l) === Number.isFinite(r) ? 0 : Number.isFinite(l) ? -1 : 1;
}

export function compareEpisodesByPublished<T extends { publishedAt: string | null; episodeNumber: number }>(
  left: T,
  right: T,
): number {
  return (
    compareTimestampDesc(left.publishedAt, right.publishedAt) || right.episodeNumber - left.episodeNumber
  );
}

export function compareColumnEpisodes<T extends { publishedAt: string | null; episodeNumber: number }>(
  left: T,
  right: T,
): number {
  return (
    right.episodeNumber - left.episodeNumber || compareTimestampDesc(left.publishedAt, right.publishedAt)
  );
}
