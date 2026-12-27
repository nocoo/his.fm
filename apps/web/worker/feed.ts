import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { categoryFeedPath, episodePublicPath, type Mention, type PublicEpisode } from '../src/shared/episode';
import { artLocation } from '../src/shared/episode-art';
import { escapeXml } from '../src/shared/primitives';
import { isEpisodeSeoIndexable, programmeColumnDescriptionForEpisodes } from '../src/shared/public-runtime';
import { parseSeoOverride } from '../src/shared/seo';
import { getAppearance } from './appearance';
import { listCategories } from './categories';
import { HttpError } from './http';
import { getSiteSeo } from './seo-store';

export type PersistedAudioMime = 'audio/mpeg' | 'audio/wav';
export type PersistedAudioMeta = {
  audioSizeBytes: number | null;
  audioMimeType: PersistedAudioMime | null;
  audioMetaUrl: string | null;
};

type FeedEpisode = Pick<
  PublicEpisode,
  | 'id'
  | 'title'
  | 'slug'
  | 'category'
  | 'summary'
  | 'mentions'
  | 'audioUrl'
  | 'durationSeconds'
  | 'publishedAt'
  | 'coverUrl'
  | 'episodeNumber'
> &
  PersistedAudioMeta & { guid: string; categoryName: string };

async function feedEpisodes(db: D1Database, categoryId?: string): Promise<FeedEpisode[]> {
  const now = new Date().toISOString();
  const result = await db
    .prepare(
      `SELECT e.id, e.title, e.slug, e.category, e.summary, e.seo AS seoRaw, e.audio_url AS audioUrl,
        e.audio_size_bytes AS audioSizeBytes, e.audio_mime_type AS audioMimeType, e.audio_meta_url AS audioMetaUrl,
        e.duration_seconds AS durationSeconds, e.published_at AS publishedAt, e.cover_url AS coverUrl,
        e.episode_number AS episodeNumber, c.name AS categoryName,
        COALESCE(e.rss_guid, 'urn:his.fm:episode:' || e.id) AS guid
      FROM episodes e JOIN categories c ON c.id = e.category
      WHERE e.status = 'published' AND e.published_at <= ?
      ORDER BY e.published_at DESC, e.episode_number DESC`,
    )
    .bind(now)
    .all<Omit<FeedEpisode, 'mentions'> & { seoRaw: string }>();
  if (!result.success) throw new HttpError(503, '播客订阅暂时无法读取');
  const indexable = result.results.filter((row) =>
    isEpisodeSeoIndexable(parseSeoOverride(String(row.seoRaw ?? '{}'))),
  );
  const mentionsByEpisode = new Map<string, Mention[]>();
  const needsMentions = categoryId
    ? indexable.some((row) => row.category === categoryId)
    : indexable.length > 0;
  if (needsMentions) {
    const categoryClause = categoryId ? ' AND e.category = ?' : '';
    const params = categoryId ? [now, categoryId] : [now];
    const mentions = await db
      .prepare(
        `SELECT m.episode_id, m.name, m.description, m.url
         FROM episode_mentions m
         JOIN episodes e ON e.id = m.episode_id
         WHERE e.status = 'published' AND e.published_at <= ?${categoryClause}
         ORDER BY m.episode_id, m.position`,
      )
      .bind(...params)
      .all<{ episode_id: string; name: string; description: string; url: string | null }>();
    if (!mentions.success) throw new HttpError(503, '播客订阅暂时无法读取');
    for (const row of mentions.results) {
      const entries = mentionsByEpisode.get(row.episode_id) ?? [];
      entries.push({ name: row.name, description: row.description, ...(row.url ? { url: row.url } : {}) });
      mentionsByEpisode.set(row.episode_id, entries);
    }
  }
  return indexable.map((row) => ({ ...row, mentions: mentionsByEpisode.get(row.id) ?? [] }));
}

export function podcastGuid(path: string) {
  const bytes = createHash('sha1')
    .update(Buffer.from('ead4c236bf5858c6a2c6a6b28d128cb6', 'hex'))
    .update(`his.fm${path}`)
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const h = bytes.toString('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const absoluteUrl = (origin: string, path: string) => new URL(path, origin).href;

export function absoluteMedia(origin: string, mediaBase: string, value: string) {
  const url = new URL(value, origin);
  if (url.origin === new URL(origin).origin && url.pathname.startsWith('/media/')) {
    const base = new URL(`${mediaBase.replace(/\/$/, '')}/`, origin);
    base.pathname += url.pathname.slice('/media/'.length);
    base.search = url.search;
    return base.href;
  }
  return url.href;
}

function itemDescription(episode: FeedEpisode, link: string) {
  let text = '';
  for (const ch of episode.summary) {
    const escaped = escapeXml(ch);
    if (text.length + escaped.length > 8000) break;
    text += escaped;
  }
  const summary = `<p>${text}</p>`;
  if (!episode.mentions.length) return summary;
  const start = `${summary}<p>本期提到</p><ul>`;
  const more = `<p><a href="${link}">完整节目介绍与相关链接</a></p>`;
  let result = start;
  for (const m of episode.mentions) {
    const label = `${escapeXml(m.name)} — ${escapeXml(m.description)}`;
    const item = `<li>${m.url ? `<a href="${escapeXml(m.url)}">${label}</a>` : label}</li>`;
    if (result.length + item.length + 5 + more.length > 10000) break;
    result += item;
  }
  return result === start ? `${summary}${more}` : `${result}</ul>${more}`;
}

export const EMPTY_AUDIO_META: PersistedAudioMeta = {
  audioSizeBytes: null,
  audioMimeType: null,
  audioMetaUrl: null,
};

export function isImmutableAudioKey(key: string): boolean {
  return Boolean(key) && !key.startsWith('uploads/') && !key.startsWith('reference/voices/');
}

function normalizeAudioMimeType(audioUrl: string, contentType?: string): PersistedAudioMime | null {
  const type = contentType?.split(';')[0]?.trim().toLowerCase();
  if (type) return type === 'audio/mpeg' || type === 'audio/wav' ? type : null;
  try {
    const pathname = new URL(audioUrl, 'https://his.fm').pathname.toLowerCase();
    if (pathname.endsWith('.mp3')) return 'audio/mpeg';
    if (pathname.endsWith('.wav')) return 'audio/wav';
    return null;
  } catch {
    return null;
  }
}

export function normalizePersistedAudioMetadata(
  audioUrl: string | null,
  size: number | null | undefined,
  contentType: string | null | undefined,
  key: string | null,
): PersistedAudioMeta {
  if (!audioUrl || !key || !isImmutableAudioKey(key)) return EMPTY_AUDIO_META;
  if (typeof size !== 'number' || !Number.isSafeInteger(size) || size <= 0) return EMPTY_AUDIO_META;
  const mime = normalizeAudioMimeType(audioUrl, contentType ?? undefined);
  if (!mime) return EMPTY_AUDIO_META;
  return { audioSizeBytes: size, audioMimeType: mime, audioMetaUrl: audioUrl };
}

function enclosureMimeType(audioUrl: string, contentType?: string) {
  const type = contentType?.split(';')[0]?.trim().toLowerCase();
  if (type) return type === 'audio/mpeg' ? type : null;
  return new URL(audioUrl).pathname.toLowerCase().endsWith('.mp3') ? 'audio/mpeg' : null;
}

export function mediaObjectKey(origin: string, mediaBase: string, audioUrl: string) {
  if (!audioUrl.startsWith('/media/') && !/^https?:\/\//.test(audioUrl)) return null;
  try {
    const url = new URL(audioUrl, origin);
    const originHost = new URL(origin).origin;
    const base = new URL(`${mediaBase.replace(/\/$/, '')}/`, origin);
    if (url.username || url.password || url.hash) return null;
    if (url.protocol !== 'https:' && url.origin !== originHost) return null;
    const path =
      url.origin === originHost && url.pathname.startsWith('/media/')
        ? url.pathname.slice('/media/'.length)
        : url.origin === base.origin && url.pathname.startsWith(base.pathname)
          ? url.pathname.slice(base.pathname.length)
          : '';
    return path ? decodeURIComponent(path) : null;
  } catch {
    return null;
  }
}

export async function enclosureForEpisode(
  bucket: R2Bucket | undefined,
  origin: string,
  mediaBase: string,
  episode: Pick<PublicEpisode, 'audioUrl'> & Partial<PersistedAudioMeta>,
  cache: Map<string, Promise<R2Object | null>>,
) {
  if (!episode.audioUrl) return null;
  const key = mediaObjectKey(origin, mediaBase, episode.audioUrl);
  if (!key) return null;
  if (
    isImmutableAudioKey(key) &&
    episode.audioMetaUrl === episode.audioUrl &&
    typeof episode.audioSizeBytes === 'number' &&
    Number.isSafeInteger(episode.audioSizeBytes) &&
    episode.audioSizeBytes > 0 &&
    (episode.audioMimeType === 'audio/mpeg' || episode.audioMimeType === 'audio/wav')
  ) {
    if (episode.audioMimeType === 'audio/wav') return null;
    return {
      url: absoluteMedia(origin, mediaBase, episode.audioUrl),
      length: episode.audioSizeBytes,
      type: 'audio/mpeg',
    };
  }
  if (!bucket) return null;
  const pending = cache.get(key) ?? bucket.head(key);
  cache.set(key, pending);
  const head = await pending;
  if (!head || !Number.isSafeInteger(head.size) || head.size <= 0) return null;
  const url = absoluteMedia(origin, mediaBase, episode.audioUrl);
  const type = enclosureMimeType(url, head.httpMetadata?.contentType);
  return type ? { url, length: head.size, type } : null;
}

async function buildChannel(
  db: D1Database,
  origin: string,
  mediaBase: string,
  title: string,
  description: string,
  channelPath: string,
  selfHref: string,
  identityPath: string,
  episodes: FeedEpisode[],
  site: Awaited<ReturnType<typeof getSiteSeo>>,
  bucket: R2Bucket | undefined,
) {
  const cache = new Map<string, Promise<R2Object | null>>();
  const { theme } = await getAppearance(db);
  const items = (
    await Promise.all(
      episodes.map(async (ep) => {
        const publishedAt = ep.publishedAt ? new Date(ep.publishedAt) : null;
        if (!ep.title.trim() || !publishedAt || !Number.isFinite(publishedAt.getTime())) return '';
        const [enclosure, art] = await Promise.all([
          enclosureForEpisode(bucket, origin, mediaBase, ep, cache),
          artLocation({ ...ep, resource: 'episodes' }, theme),
        ]);
        if (!enclosure) return '';
        const link = escapeXml(absoluteUrl(origin, episodePublicPath(ep.category, ep.slug)));
        const dur = Math.round(ep.durationSeconds);
        const duration =
          Number.isSafeInteger(dur) && dur > 0 ? `\n  <itunes:duration>${dur}</itunes:duration>` : '';
        return `<item>
  <title>${escapeXml(ep.title)}</title>
  <link>${link}</link>
  <guid isPermaLink="${ep.guid.startsWith('https://')}">${escapeXml(ep.guid)}</guid>
  <pubDate>${publishedAt.toUTCString()}</pubDate>
  <description><![CDATA[${itemDescription(ep, link).replaceAll(']]>', ']]]]><![CDATA[>')}]]></description>
  <itunes:episode>${ep.episodeNumber}</itunes:episode>
  <itunes:episodeType>full</itunes:episodeType>
  <itunes:explicit>${site.itunesExplicit}</itunes:explicit>
  <itunes:image href="${escapeXml(absoluteUrl(origin, art.url))}" />
  <enclosure url="${escapeXml(enclosure.url)}" length="${enclosure.length}" type="${escapeXml(enclosure.type)}" />${duration}
</item>`;
      }),
    )
  )
    .filter(Boolean)
    .join('\n');
  const image = `\n    <itunes:image href="${escapeXml(absoluteMedia(origin, mediaBase, site.podcastCoverUrl || '/brand/podcast.jpg'))}" />`;
  const owner = site.podcastOwnerEmail
    ? `\n    <itunes:owner><itunes:name>${escapeXml(site.podcastAuthor)}</itunes:name><itunes:email>${escapeXml(site.podcastOwnerEmail)}</itunes:email></itunes:owner>`
    : '';
  const authorLink = site.podcastAuthorUrl
    ? `\n    <atom:author><atom:name>${escapeXml(site.podcastAuthor)}</atom:name><atom:uri>${escapeXml(site.podcastAuthorUrl)}</atom:uri></atom:author>`
    : '';
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0"
  xmlns:atom="http://www.w3.org/2005/Atom"
  xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd"
  xmlns:content="http://purl.org/rss/1.0/modules/content/"
  xmlns:podcast="https://podcastindex.org/namespace/1.0">
  <channel>
    <title>${escapeXml(title)}</title>
    <link>${escapeXml(absoluteUrl(origin, channelPath))}</link>
    <description>${escapeXml(description)}</description>
    <language>${escapeXml(site.language)}</language>
    <itunes:author>${escapeXml(site.podcastAuthor)}</itunes:author>
    <itunes:summary>${escapeXml(description)}</itunes:summary>
    <itunes:explicit>${site.itunesExplicit}</itunes:explicit>${image}${owner}${authorLink}
    <itunes:category text="${escapeXml(site.itunesCategory)}" />
    <podcast:guid>${podcastGuid(identityPath)}</podcast:guid>
    <podcast:locked>no</podcast:locked>
    <atom:link href="${escapeXml(selfHref)}" rel="self" type="application/rss+xml"/>
    ${items}
  </channel>
</rss>`;
}

export async function buildRssFeed(
  db: D1Database,
  origin: string,
  mediaBase: string,
  bucket?: R2Bucket,
): Promise<string> {
  const [site, categories, episodes] = await Promise.all([
    getSiteSeo(db),
    listCategories(db),
    feedEpisodes(db),
  ]);
  return buildChannel(
    db,
    origin,
    mediaBase,
    site.siteName,
    programmeColumnDescriptionForEpisodes(categories, episodes),
    '/',
    absoluteUrl(origin, '/feed.xml'),
    '/feed.xml',
    episodes,
    site,
    bucket,
  );
}

export async function buildCategoryRssFeed(
  db: D1Database,
  origin: string,
  mediaBase: string,
  categoryId: string,
  categoryName: string,
  bucket?: R2Bucket,
): Promise<string> {
  const [site, categories, allEpisodes, identity] = await Promise.all([
    getSiteSeo(db),
    listCategories(db),
    feedEpisodes(db, categoryId),
    db
      .prepare('SELECT rss_identity FROM categories WHERE id = ?')
      .bind(categoryId)
      .first<{ rss_identity: string | null }>(),
  ]);
  if (!identity?.rss_identity) throw new HttpError(503, '栏目订阅标识暂时不可用');
  const episodes = allEpisodes
    .filter((ep) => ep.category === categoryId)
    .sort(
      (a, b) => b.episodeNumber - a.episodeNumber || (b.publishedAt ?? '').localeCompare(a.publishedAt ?? ''),
    );
  if (!episodes.length) throw new HttpError(404, '这个栏目还没有已发布的节目');
  return buildChannel(
    db,
    origin,
    mediaBase,
    `${categoryName} · ${site.siteName}`,
    `${categoryName} · ${programmeColumnDescriptionForEpisodes(categories, allEpisodes)}`,
    `/episodes?category=${categoryId}`,
    absoluteUrl(origin, categoryFeedPath(categoryId)),
    categoryFeedPath(identity.rss_identity),
    episodes,
    site,
    bucket,
  );
}
