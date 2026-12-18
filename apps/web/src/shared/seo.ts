import { z } from 'zod';
import type { PublicCategory } from './category';
import type { Mention, PublicEpisode } from './episode';
import { episodeCanonicalUrl, episodePublicPath } from './episode';
import {
  escapeHtml,
  httpsUrlSchema,
  mediaUrlSchema,
  type SeoOverride,
  seoOverrideSchema,
  stripDefaults,
} from './primitives';
import {
  APPLE_PODCASTS_URL,
  CATALOGUE_PAGE_SIZE,
  catalogueCanonical,
  programmeColumnDescription,
} from './public-runtime';

export { type SeoOverride, seoOverrideSchema };

const mediaUrl = mediaUrlSchema(true);

export const siteSeoSchema = z.strictObject({
  siteName: z.string().trim().min(1).max(80).default('his.fm'),
  titleSuffix: z.string().trim().max(80).default(' · his.fm'),
  defaultTitle: z.string().trim().min(1).max(120).default('his.fm · 世界很快，你可以慢慢来'),
  defaultDescription: z
    .string()
    .trim()
    .min(1)
    .max(320)
    .default('his.fm，一档给开发者的中文播客。聊 AI，聊工作，也聊屏幕之外正在发生的生活。'),
  defaultOgImageUrl: mediaUrl.or(z.literal('')).default('/brand/share.jpg'),
  podcastDescription: z
    .string()
    .trim()
    .min(1)
    .max(4000)
    .default(
      'his.fm 是一档面向开发者和技术从业者的中文播客。我们在「每日手冲」里梳理 AI 与科技动态，也在「主理人手札」里聊团队管理、组织变化与工作中的具体问题。世界很快，你可以慢慢来：一起理解技术，也关心屏幕之外的生活。',
    ),
  podcastAuthor: z.string().trim().min(1).max(120).default('his.fm'),
  podcastAuthorType: z.enum(['Person', 'Organization']).default('Organization'),
  podcastAuthorUrl: httpsUrlSchema('请使用不含凭据的 HTTPS 主页地址').or(z.literal('')).default(''),
  podcastCoverUrl: mediaUrl
    .refine(
      (value) =>
        URL.canParse(value, 'https://his.fm') &&
        /\.(?:png|jpe?g)$/i.test(new URL(value, 'https://his.fm').pathname),
      { message: '播客封面请使用 PNG 或 JPEG 图片地址' },
    )
    .or(z.literal(''))
    .default(''),
  podcastOwnerEmail: z.string().trim().max(254).email().or(z.literal('')).default(''),
  language: z.string().trim().min(2).max(12).default('zh-CN'),
  itunesCategory: z.string().trim().min(1).max(80).default('Technology'),
  itunesExplicit: z.boolean().default(false),
  twitterSite: z.string().trim().max(80).optional(),
  overrides: seoOverrideSchema.partial().optional(),
});
export type SiteSeo = z.infer<typeof siteSeoSchema>;

export const siteSeoUpdateSchema = z
  .strictObject(stripDefaults(siteSeoSchema.shape))
  .partial()
  .extend({ version: z.number().int().positive() })
  .strict();
export type SiteSeoUpdate = z.infer<typeof siteSeoUpdateSchema>;
export type SiteSeoRecord = SiteSeo & { version: number; updatedAt: string; updatedBy: string };

export function parseSeoOverride(raw: string | SeoOverride | null | undefined): SeoOverride {
  if (!raw) return {};
  try {
    const parsed = seoOverrideSchema.safeParse(typeof raw === 'string' ? JSON.parse(raw) : raw);
    return parsed.success ? parsed.data : {};
  } catch {
    return {};
  }
}

export type ResolvedPageSeo = {
  title: string;
  description: string;
  canonical: string;
  ogImageUrl: string;
  noindex: boolean;
  ogType: 'website' | 'article' | 'music.song';
  siteName?: string;
  locale?: string;
};

const ogLocale = (language: string) => language.trim().replace(/-/g, '_');

const absoluteAsset = (origin: string, url: string) =>
  /^https:\/\//.test(url) ? url : `${origin}${url.startsWith('/') ? url : `/${url}`}`;

export function resolveSiteDefaults(site: SiteSeo, origin: string): ResolvedPageSeo {
  const m = { ...site.overrides };
  return {
    title: m.title ?? site.defaultTitle,
    description: m.description ?? site.defaultDescription,
    canonical: `${origin}/`,
    ogImageUrl: absoluteAsset(origin, m.ogImageUrl ?? (site.defaultOgImageUrl || '/brand/share.jpg')),
    noindex: m.noindex ?? false,
    ogType: 'website',
    siteName: site.siteName,
    locale: ogLocale(site.language),
  };
}

export function resolveAboutPageSeo(site: SiteSeo, origin: string, override?: SeoOverride): ResolvedPageSeo {
  const base = resolveSiteDefaults(site, origin);
  const m = { ...site.overrides, ...override };
  return {
    ...base,
    title: m.title ?? '关于 his.fm · 代码之外，还有生活',
    description:
      m.description ?? 'his.fm 是一档给开发者的中文播客，聊技术变化、工作节奏，也聊屏幕之外的生活。',
    canonical: `${origin}/about`,
    ogImageUrl: override?.ogImageUrl ? absoluteAsset(origin, override.ogImageUrl) : base.ogImageUrl,
    noindex: m.noindex ?? false,
  };
}

export function resolveCatalogueSeo(
  site: SiteSeo,
  origin: string,
  episodeCount: number,
  category?: PublicCategory,
  override: SeoOverride | undefined = category?.seo,
  page = 1,
  pageSize = CATALOGUE_PAGE_SIZE,
): ResolvedPageSeo {
  const base = resolveSiteDefaults(site, origin);
  const m = { ...site.overrides, ...override };
  return {
    ...base,
    title:
      m.title ??
      (category ? `${category.name} · 全部播客${site.titleSuffix}` : `全部播客${site.titleSuffix}`),
    description:
      m.description ??
      (category
        ? `在「${category.name}」收听已发布的节目，浏览每期摘要、话题与参考资料。`
        : '浏览 his.fm 全部已发布播客节目，按栏目筛选或搜索感兴趣的话题，在线收听中文开发者播客，阅读每期内容摘要、讨论要点与参考资料。'),
    canonical: catalogueCanonical(origin, category?.id ?? null, page, pageSize, episodeCount),
    ogImageUrl: override?.ogImageUrl ? absoluteAsset(origin, override.ogImageUrl) : base.ogImageUrl,
    noindex: episodeCount === 0 || (m.noindex ?? false),
  };
}

function clampDescription(value: string, max = 80) {
  const text = value.trim().replace(/\s+/g, ' ');
  return text.length <= max ? text : `${text.slice(0, max).trimEnd()}…`;
}

export function resolveEpisodePageSeo(
  site: SiteSeo,
  origin: string,
  episode: PublicEpisode,
  override?: SeoOverride,
): ResolvedPageSeo {
  const m = { ...site.overrides, ...override };
  return {
    title: m.title ?? `${episode.title}${site.titleSuffix}`,
    description: m.description ?? clampDescription(episode.summary),
    canonical: episodeCanonicalUrl(origin, episode),
    ogImageUrl: absoluteAsset(
      origin,
      override?.ogImageUrl ?? `/episodes/${encodeURIComponent(episode.id)}/share.jpg`,
    ),
    noindex: m.noindex ?? false,
    ogType: 'article',
    siteName: site.siteName,
    locale: ogLocale(site.language),
  };
}

export function iso8601Duration(seconds: number): string | undefined {
  if (!Number.isFinite(seconds) || seconds <= 0) return undefined;
  const t = Math.round(seconds);
  const [h, m, s] = [Math.floor(t / 3600), Math.floor((t % 3600) / 60), t % 60];
  return `PT${h ? `${h}H` : ''}${m ? `${m}M` : ''}${s || (!h && !m) ? `${s}S` : ''}`;
}

export function podcastEpisodeMentionsJsonLd(mentions: Mention[]) {
  return mentions.map(({ name, description, url }) => ({
    '@type': 'Thing',
    name,
    description,
    ...(url ? { url } : {}),
  }));
}

const PERSON_IDENTITY_URLS = ['https://lizheng.me', 'https://lizheng.dev', 'https://lizheng.blog'];
const PERSON_IDENTITY_HOSTS = new Set(['lizheng.me', 'lizheng.dev', 'lizheng.blog']);

export function podcastAuthorJsonLd(site: SiteSeo) {
  let isOwnerPerson = false;
  if (site.podcastAuthorType === 'Person' && site.podcastAuthorUrl) {
    try {
      isOwnerPerson = PERSON_IDENTITY_HOSTS.has(new URL(site.podcastAuthorUrl).hostname);
    } catch {
      isOwnerPerson = false;
    }
  }
  const normalizedUrl = site.podcastAuthorUrl ? site.podcastAuthorUrl.replace(/\/+$/, '') : '';
  return {
    ...(isOwnerPerson ? { '@id': 'https://lizheng.me/#person' } : {}),
    '@type': site.podcastAuthorType,
    name: site.podcastAuthor,
    ...(site.podcastAuthorUrl ? { url: site.podcastAuthorUrl } : {}),
    ...(isOwnerPerson ? { sameAs: PERSON_IDENTITY_URLS.filter((u) => u !== normalizedUrl) } : {}),
  };
}

export function podcastSeriesJsonLd(origin: string, site: SiteSeo, categories: PublicCategory[] = []) {
  return {
    '@context': 'https://schema.org',
    '@type': 'PodcastSeries',
    name: site.siteName,
    description: categories.length ? programmeColumnDescription(categories) : site.podcastDescription,
    url: `${origin}/`,
    image: absoluteAsset(origin, site.defaultOgImageUrl),
    webFeed: `${origin}/feed.xml`,
    sameAs: [APPLE_PODCASTS_URL],
    inLanguage: site.language,
    author: podcastAuthorJsonLd(site),
  };
}

export function podcastEpisodeJsonLd(
  origin: string,
  episode: PublicEpisode,
  site: SiteSeo,
  audioAbsoluteUrl?: string | null,
) {
  const duration = iso8601Duration(episode.durationSeconds);
  return {
    '@context': 'https://schema.org',
    '@type': 'PodcastEpisode',
    name: episode.title,
    description: episode.summary,
    url: episodeCanonicalUrl(origin, episode),
    episodeNumber: episode.episodeNumber,
    image: `${origin}/episodes/${encodeURIComponent(episode.id)}/art.jpg`,
    datePublished: episode.publishedAt ?? episode.updatedAt,
    author: podcastAuthorJsonLd(site),
    ...(audioAbsoluteUrl
      ? {
          associatedMedia: {
            '@type': 'MediaObject',
            contentUrl: audioAbsoluteUrl,
            encodingFormat: 'audio/mpeg',
            ...(duration ? { duration } : {}),
          },
          ...(duration ? { timeRequired: duration } : {}),
        }
      : {}),
    ...(episode.mentions.length ? { mentions: podcastEpisodeMentionsJsonLd(episode.mentions) } : {}),
    partOfSeries: { '@type': 'PodcastSeries', name: 'his.fm', url: `${origin}/` },
  };
}

export function breadcrumbJsonLd(origin: string, items: Array<{ name: string; path: string }>) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((item, i) => ({
      '@type': 'ListItem',
      position: i + 1,
      name: item.name,
      item: `${origin}${item.path}`,
    })),
  };
}

export function episodeBreadcrumbs(origin: string, category: PublicCategory, episode: PublicEpisode) {
  return breadcrumbJsonLd(origin, [
    { name: '首页', path: '/' },
    { name: '全部播客', path: '/episodes' },
    { name: category.name, path: `/episodes?category=${encodeURIComponent(category.id)}` },
    { name: episode.title, path: episodePublicPath(episode.category, episode.slug) },
  ]);
}

const MANAGED_HEAD_RE =
  /(?:<title>[\s\S]*?<\/title>|<meta name="(?:description|robots|twitter:[^"]+)"[^>]*>|<link rel="canonical"[^>]*>|<link rel="alternate" type="application\/rss\+xml"[^>]*>|<meta property="og:[^"]+"[^>]*>|<script type="application\/ld\+json">[\s\S]*?<\/script>)\s*/gi;

export function seoHeadTags(seo: ResolvedPageSeo, origin: string, extraHead = '') {
  const tags = [
    `<title>${escapeHtml(seo.title)}</title>`,
    `<meta name="description" content="${escapeHtml(seo.description)}" />`,
    `<meta name="robots" content="${seo.noindex ? 'noindex, follow' : 'index, follow'}" />`,
    ...(seo.canonical ? [`<link rel="canonical" href="${escapeHtml(seo.canonical)}" />`] : []),
    `<link rel="alternate" type="application/rss+xml" href="${escapeHtml(`${origin}/feed.xml`)}" />`,
    `<meta property="og:type" content="${escapeHtml(seo.ogType)}" />`,
    ...(seo.siteName ? [`<meta property="og:site_name" content="${escapeHtml(seo.siteName)}" />`] : []),
    ...(seo.locale ? [`<meta property="og:locale" content="${escapeHtml(seo.locale)}" />`] : []),
    `<meta property="og:title" content="${escapeHtml(seo.title)}" />`,
    `<meta property="og:description" content="${escapeHtml(seo.description)}" />`,
    ...(seo.canonical ? [`<meta property="og:url" content="${escapeHtml(seo.canonical)}" />`] : []),
    `<meta property="og:image" content="${escapeHtml(seo.ogImageUrl)}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${escapeHtml(seo.title)}" />`,
    `<meta name="twitter:description" content="${escapeHtml(seo.description)}" />`,
    `<meta name="twitter:image" content="${escapeHtml(seo.ogImageUrl)}" />`,
  ];
  return extraHead ? `${tags.join('\n')}\n${extraHead}` : tags.join('\n');
}

export function injectSeoIntoHtml(
  html: string,
  seo: ResolvedPageSeo,
  jsonLd?: unknown[],
  origin?: string,
  extraHead = '',
) {
  const head = seoHeadTags(seo, origin ?? new URL(seo.canonical).origin, extraHead);
  const blocks = jsonLd?.length
    ? jsonLd
        .map(
          (b) =>
            `<script type="application/ld+json" nonce="__HISFM_CSP_NONCE__">${JSON.stringify(b).replace(/</g, '\\u003c').replaceAll('__HISFM_CSP_NONCE__', '\\u005f_HISFM_CSP_NONCE__')}</script>`,
        )
        .join('\n')
    : '';
  const injection = `${head}\n${blocks}`;
  const stripped = html.replace(MANAGED_HEAD_RE, '');
  return stripped.includes('</head>')
    ? stripped.replace('</head>', `${injection}\n</head>`)
    : `${injection}\n${stripped}`;
}

export function clearClientJsonLd() {
  for (const node of document.querySelectorAll('script[type="application/ld+json"]')) node.remove();
}

function upsertHeadTag(tag: 'meta' | 'link', keyAttr: string, keyVal: string, valAttr: string, val: string) {
  let el = document.querySelector(`${tag}[${keyAttr}="${keyVal}"]`);
  if (!el) {
    el = document.createElement(tag);
    el.setAttribute(keyAttr, keyVal);
    document.head.appendChild(el);
  }
  el.setAttribute(valAttr, val);
}

export function applyClientSeo(seo: ResolvedPageSeo, jsonLd?: unknown[]) {
  document.title = seo.title;
  upsertHeadTag('meta', 'name', 'description', 'content', seo.description);
  upsertHeadTag('meta', 'name', 'robots', 'content', seo.noindex ? 'noindex, follow' : 'index, follow');
  upsertHeadTag('link', 'rel', 'canonical', 'href', seo.canonical);
  for (const [k, v] of [
    ['og:title', seo.title],
    ['og:description', seo.description],
    ['og:url', seo.canonical],
    ['og:type', seo.ogType],
    ['og:image', seo.ogImageUrl],
    ...(seo.siteName ? [['og:site_name', seo.siteName] as const] : []),
    ...(seo.locale ? [['og:locale', seo.locale] as const] : []),
  ])
    upsertHeadTag('meta', 'property', k, 'content', v);
  for (const [k, v] of [
    ['twitter:title', seo.title],
    ['twitter:description', seo.description],
    ['twitter:image', seo.ogImageUrl],
  ])
    upsertHeadTag('meta', 'name', k, 'content', v);
  clearClientJsonLd();
  if (jsonLd?.length) {
    const script = document.createElement('script');
    script.id = 'page-jsonld';
    script.type = 'application/ld+json';
    script.text = JSON.stringify(jsonLd.length === 1 ? jsonLd[0] : jsonLd);
    document.head.appendChild(script);
  }
}
