import { hasScope } from '@his-fm/contracts';
import type { z } from 'zod';
import {
  type Episode,
  type EpisodeInput,
  type EpisodeTopic,
  episodeCreateSchema,
  episodeDisplaySchema,
  episodeUpdateSchema,
  type Mention,
  type PublicEpisode,
  type PublicEpisodeSummary,
  projectPublicEpisode,
  projectPublicEpisodeSummary,
} from '../src/shared/episode';
import { withShareArtwork } from '../src/shared/episode-art';
import type { Actor } from '../src/shared/production';
import { filterIndexableEpisodes } from '../src/shared/public-runtime';
import { parseSeoOverride } from '../src/shared/seo';
import { getCategory } from './categories';
import {
  batchInsertWithEpisodeNumberClaim,
  deleteHolderEpisodeNumberClaims,
  episodeClaimReplaceStatements,
  resolveEpisodePatchEpisodeNumber,
} from './episode-numbering';
import {
  EMPTY_AUDIO_META,
  isImmutableAudioKey,
  mediaObjectKey,
  normalizePersistedAudioMetadata,
  type PersistedAudioMeta,
} from './feed';
import { HttpError, isUniqueConflict, json, readJson, requireScope, versionQuery } from './http';
import { getSiteSeo } from './seo-store';

type EpisodeUpdate = z.infer<typeof episodeUpdateSchema>;

const EPISODE_SUMMARY_COLS = `id, version, source_production_id AS sourceProductionId, slug, episode_number AS episodeNumber,
  title, summary, cover_url AS coverUrl, category, tags, seo, duration_seconds AS durationSeconds,
  audio_url AS audioUrl, status, featured, published_at AS publishedAt, created_at AS createdAt, updated_at AS updatedAt`;

const EPISODE_PUBLIC_DETAIL_COLS = `id, version, source_production_id AS sourceProductionId, slug, episode_number AS episodeNumber,
  title, summary, lead, research_note AS researchNote, credits, body, cover_url AS coverUrl,
  category, tags, seo, duration_seconds AS durationSeconds, audio_url AS audioUrl, status, featured,
  published_at AS publishedAt, created_at AS createdAt, updated_at AS updatedAt`;

const EPISODE_COLS = `id, version, source_production_id AS sourceProductionId, slug, episode_number AS episodeNumber,
  title, summary, transcript, lead, research_note AS researchNote, credits, body, cover_url AS coverUrl,
  category, tags, seo, duration_seconds AS durationSeconds, audio_url AS audioUrl, status, featured,
  published_at AS publishedAt, created_at AS createdAt, updated_at AS updatedAt`;

const EPISODE_AUDIO_META_COLS = `audio_size_bytes AS audioSizeBytes, audio_mime_type AS audioMimeType, audio_meta_url AS audioMetaUrl`;

const HYDRATE_CHUNK_SIZE = 50;

type EpisodeSummaryRow = Pick<
  Episode,
  | 'id'
  | 'version'
  | 'sourceProductionId'
  | 'slug'
  | 'episodeNumber'
  | 'title'
  | 'summary'
  | 'coverUrl'
  | 'category'
  | 'durationSeconds'
  | 'audioUrl'
  | 'status'
  | 'publishedAt'
  | 'createdAt'
  | 'updatedAt'
> & {
  tags: string;
  seo: string;
  featured: number;
};

export type PublishedEpisodeSummaryRecord = Omit<EpisodeSummaryRow, 'tags' | 'seo' | 'featured'> & {
  tags: string[];
  seo: Episode['seo'];
  featured: boolean;
};

type EpisodeRow = Omit<Episode, 'topics' | 'mentions' | 'tags' | 'seo' | 'featured'> & {
  tags: string;
  seo: string;
  featured: number;
};

type TopicRow = { episode_id: string; title: string; detail: string; source_urls: string };
type MentionRow = { episode_id: string; name: string; description: string; url: string | null };

export async function resolveCategoryAlias(db: D1Database, categoryId: string): Promise<string> {
  let resolved = categoryId;
  for (let hop = 0; hop < 8; hop += 1) {
    const row = await db
      .prepare('SELECT category_id AS categoryId FROM category_id_aliases WHERE alias = ?')
      .bind(resolved)
      .first<{ categoryId: string }>();
    if (!row || row.categoryId === resolved) return resolved;
    resolved = row.categoryId;
  }
  return resolved;
}

export async function findPublishedEpisodeBySlug(
  db: D1Database,
  slug: string,
): Promise<{ category: string; slug: string } | null> {
  const row = await db
    .prepare(
      "SELECT category, slug FROM episodes WHERE slug = ? AND status = 'published' AND published_at <= ? ORDER BY published_at ASC, id ASC LIMIT 1",
    )
    .bind(slug, new Date().toISOString())
    .first<{ category: string; slug: string }>();
  return row ? { category: row.category, slug: row.slug } : null;
}

function parseEpisodeSummaryRow(row: EpisodeSummaryRow): PublishedEpisodeSummaryRecord {
  return {
    ...row,
    tags: JSON.parse(row.tags) as string[],
    seo: parseSeoOverride(row.seo),
    featured: Boolean(row.featured),
  };
}

async function hydrateEpisodes(db: D1Database, rows: EpisodeRow[]): Promise<Episode[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < ids.length; i += HYDRATE_CHUNK_SIZE) {
    const chunk = ids.slice(i, i + HYDRATE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    statements.push(
      db
        .prepare(
          `SELECT episode_id, title, detail, source_urls FROM episode_topics WHERE episode_id IN (${placeholders}) ORDER BY episode_id, position`,
        )
        .bind(...chunk),
      db
        .prepare(
          `SELECT episode_id, name, description, url FROM episode_mentions WHERE episode_id IN (${placeholders}) ORDER BY episode_id, position`,
        )
        .bind(...chunk),
    );
  }
  const results = await db.batch<TopicRow | MentionRow>(statements);
  const topics = new Map<string, EpisodeTopic[]>();
  const mentions = new Map<string, Mention[]>();
  for (let i = 0; i < results.length; i += 2) {
    for (const row of results[i].results as TopicRow[]) {
      const list = topics.get(row.episode_id) ?? [];
      list.push({
        title: row.title,
        detail: row.detail,
        sourceUrls: JSON.parse(row.source_urls) as string[],
      });
      topics.set(row.episode_id, list);
    }
    for (const row of results[i + 1].results as MentionRow[]) {
      const list = mentions.get(row.episode_id) ?? [];
      list.push({ name: row.name, description: row.description, ...(row.url ? { url: row.url } : {}) });
      mentions.set(row.episode_id, list);
    }
  }
  return rows.map((row) => ({
    ...row,
    tags: JSON.parse(row.tags) as string[],
    seo: parseSeoOverride(row.seo),
    featured: Boolean(row.featured),
    topics: topics.get(row.id) ?? [],
    mentions: mentions.get(row.id) ?? [],
  }));
}

export async function readPublishedEpisodeSummaries(
  db: D1Database,
): Promise<PublishedEpisodeSummaryRecord[]> {
  const result = await db
    .prepare(
      `SELECT ${EPISODE_SUMMARY_COLS} FROM episodes WHERE status = 'published' AND published_at <= ? ORDER BY published_at DESC, episode_number DESC`,
    )
    .bind(new Date().toISOString())
    .all<EpisodeSummaryRow>();
  return result.results.map(parseEpisodeSummaryRow);
}

export async function readPublishedEpisodeDetail(db: D1Database, id: string): Promise<Episode | null> {
  const row = await db
    .prepare(
      `SELECT ${EPISODE_PUBLIC_DETAIL_COLS} FROM episodes WHERE id = ? AND status = 'published' AND published_at <= ?`,
    )
    .bind(id, new Date().toISOString())
    .first<Omit<EpisodeRow, 'transcript'>>();
  if (!row) return null;
  return (await hydrateEpisodes(db, [{ ...row, transcript: '' }]))[0];
}

export async function listPublishedEpisodeSummaries(
  db: D1Database,
  origin = 'https://his.fm',
): Promise<PublicEpisodeSummary[]> {
  const { version: _v, updatedAt: _a, updatedBy: _b, ...seo } = await getSiteSeo(db);
  return filterIndexableEpisodes(await readPublishedEpisodeSummaries(db), origin, seo).map(
    projectPublicEpisodeSummary,
  );
}

export async function listAllEpisodes(db: D1Database, actor?: Actor): Promise<Episode[]> {
  if (!actor) throw new HttpError(403, 'Missing scope: episodes:read');
  requireScope(actor, 'episodes:read');
  const result = await db
    .prepare(`SELECT ${EPISODE_COLS} FROM episodes ORDER BY updated_at DESC, episode_number DESC`)
    .all<EpisodeRow>();
  return hydrateEpisodes(db, result.results);
}

export async function getPublishedEpisodeWithAudioMeta(
  db: D1Database,
  key: string,
  options: { category?: string; origin?: string } = {},
): Promise<{ episode: PublicEpisode; audioMeta: PersistedAudioMeta }> {
  const origin = options.origin ?? 'https://his.fm';
  const target = options.category
    ? { category: await resolveCategoryAlias(db, options.category), slug: key }
    : await findPublishedEpisodeBySlug(db, key);
  const row = target
    ? await db
        .prepare(
          `SELECT ${EPISODE_PUBLIC_DETAIL_COLS}, ${EPISODE_AUDIO_META_COLS} FROM episodes WHERE category = ? AND slug = ? AND status = 'published' AND published_at <= ?`,
        )
        .bind(target.category, target.slug, new Date().toISOString())
        .first<Omit<EpisodeRow, 'transcript'> & PersistedAudioMeta>()
    : null;
  if (!row) throw new HttpError(404, '这期节目不存在');
  const { audioSizeBytes, audioMimeType, audioMetaUrl, ...publicRow } = row;
  const [[episode], site, categories] = await Promise.all([
    hydrateEpisodes(db, [{ ...publicRow, transcript: '' }]),
    getSiteSeo(db),
    db.prepare('SELECT id, name FROM categories').all<{ id: string; name: string }>(),
  ]);
  const categoryName = categories.results.find((c) => c.id === episode.category)?.name ?? episode.category;
  return {
    episode: await withShareArtwork(projectPublicEpisode(episode, origin, { site, categoryName }), origin),
    audioMeta: {
      audioSizeBytes: audioSizeBytes ?? null,
      audioMimeType: audioMimeType ?? null,
      audioMetaUrl: audioMetaUrl ?? null,
    },
  };
}

export async function getEpisode(
  db: D1Database,
  key: string,
  publishedOnly: boolean,
  actor?: Actor,
  options: { category?: string; origin?: string } = {},
): Promise<Episode | PublicEpisode> {
  if (!publishedOnly) {
    if (!actor) throw new HttpError(403, 'Missing scope: episodes:read');
    requireScope(actor, 'episodes:read');
    const row = await db
      .prepare(`SELECT ${EPISODE_COLS} FROM episodes WHERE id = ?`)
      .bind(key)
      .first<EpisodeRow>();
    if (!row) throw new HttpError(404, '这期节目不存在');
    return (await hydrateEpisodes(db, [row]))[0];
  }
  return (await getPublishedEpisodeWithAudioMeta(db, key, options)).episode;
}

/** When a fence is given, the rows only change for the snapshot that fence produced. */
export function childStatements(
  db: D1Database,
  id: string,
  input: { topics?: EpisodeTopic[]; mentions?: Mention[] },
  fence?: { productionId?: string; writeId?: string },
) {
  if (fence?.productionId && fence.writeId) {
    const statements: D1PreparedStatement[] = [];
    if (input.topics) {
      statements.push(
        db
          .prepare(
            'DELETE FROM episode_topics WHERE episode_id IN (SELECT id FROM episodes WHERE source_production_id = ? AND write_id = ?)',
          )
          .bind(fence.productionId, fence.writeId),
        ...input.topics.map((topic, i) =>
          db
            .prepare(
              'INSERT INTO episode_topics (episode_id, position, title, detail, source_urls) SELECT id, ?, ?, ?, ? FROM episodes WHERE source_production_id = ? AND write_id = ?',
            )
            .bind(
              i + 1,
              topic.title,
              topic.detail,
              JSON.stringify(topic.sourceUrls),
              fence.productionId,
              fence.writeId,
            ),
        ),
      );
    }
    if (input.mentions) {
      statements.push(
        db
          .prepare(
            'DELETE FROM episode_mentions WHERE episode_id IN (SELECT id FROM episodes WHERE source_production_id = ? AND write_id = ?)',
          )
          .bind(fence.productionId, fence.writeId),
        ...input.mentions.map((m, i) =>
          db
            .prepare(
              'INSERT INTO episode_mentions (episode_id, position, name, description, url) SELECT id, ?, ?, ?, ? FROM episodes WHERE source_production_id = ? AND write_id = ?',
            )
            .bind(i + 1, m.name, m.description, m.url ?? null, fence.productionId, fence.writeId),
        ),
      );
    }
    return statements;
  }
  const guard = fence?.writeId
    ? ' AND EXISTS (SELECT 1 FROM episodes WHERE id = ? AND write_id = ?)'
    : fence?.productionId
      ? ' AND EXISTS (SELECT 1 FROM episodes WHERE id = ? AND source_production_id = ?)'
      : '';
  const insertGuard = fence?.writeId
    ? ' WHERE EXISTS (SELECT 1 FROM episodes WHERE id = ? AND write_id = ?)'
    : fence?.productionId
      ? ' WHERE EXISTS (SELECT 1 FROM episodes WHERE id = ? AND source_production_id = ?)'
      : '';
  const gp = fence?.writeId ? [id, fence.writeId] : fence?.productionId ? [id, fence.productionId] : [];
  const statements: D1PreparedStatement[] = [];
  if (input.topics) {
    statements.push(
      db.prepare(`DELETE FROM episode_topics WHERE episode_id = ?${guard}`).bind(id, ...gp),
      ...input.topics.map((topic, i) =>
        db
          .prepare(
            `INSERT INTO episode_topics (episode_id, position, title, detail, source_urls) SELECT ?, ?, ?, ?, ?${insertGuard}`,
          )
          .bind(id, i + 1, topic.title, topic.detail, JSON.stringify(topic.sourceUrls), ...gp),
      ),
    );
  }
  if (input.mentions) {
    statements.push(
      db.prepare(`DELETE FROM episode_mentions WHERE episode_id = ?${guard}`).bind(id, ...gp),
      ...input.mentions.map((m, i) =>
        db
          .prepare(
            `INSERT INTO episode_mentions (episode_id, position, name, description, url) SELECT ?, ?, ?, ?, ?${insertGuard}`,
          )
          .bind(id, i + 1, m.name, m.description, m.url ?? null, ...gp),
      ),
    );
  }
  return statements;
}

function episodeValues(input: EpisodeInput, episodeNumber: number) {
  return [
    input.slug,
    episodeNumber,
    input.title,
    input.summary,
    input.transcript,
    input.lead,
    input.researchNote,
    input.credits,
    input.body,
    input.coverUrl,
    input.category,
    JSON.stringify(input.tags),
    JSON.stringify(input.seo ?? {}),
    input.durationSeconds,
    input.audioUrl,
    input.status,
    Number(input.featured),
    input.publishedAt,
  ];
}

export type EpisodeMutationContext = {
  bucket?: R2Bucket;
  origin: string;
  mediaBase: string;
  onArtAffectingMutation?: (episodeId: string) => void;
};

async function resolveEpisodeAudioMeta(
  audioUrl: string | null,
  current: (EpisodeRow & PersistedAudioMeta) | null,
  media?: Pick<EpisodeMutationContext, 'bucket' | 'origin' | 'mediaBase'>,
): Promise<PersistedAudioMeta> {
  if (!audioUrl || !media) return EMPTY_AUDIO_META;
  const key = mediaObjectKey(media.origin, media.mediaBase, audioUrl);
  if (!key || !isImmutableAudioKey(key)) return EMPTY_AUDIO_META;
  if (
    current &&
    current.audioUrl === audioUrl &&
    current.audioMetaUrl === audioUrl &&
    current.audioSizeBytes != null &&
    current.audioMimeType != null
  ) {
    return {
      audioSizeBytes: current.audioSizeBytes,
      audioMimeType: current.audioMimeType,
      audioMetaUrl: current.audioMetaUrl,
    };
  }
  if (!media.bucket) return EMPTY_AUDIO_META;
  try {
    const head = await media.bucket.head(key);
    if (!head) return EMPTY_AUDIO_META;
    return normalizePersistedAudioMetadata(audioUrl, head.size, head.httpMetadata?.contentType, key);
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'episode_audio_meta_head_failed',
        key,
        message: error instanceof Error ? error.message : String(error),
      }),
    );
    return EMPTY_AUDIO_META;
  }
}

function episodeArtworkChanged(
  previous: EpisodeRow | null,
  next: Pick<EpisodeRow, 'status' | 'publishedAt' | 'title' | 'episodeNumber' | 'coverUrl' | 'category'>,
  nowMs: number,
) {
  if (next.status !== 'published' || !next.publishedAt || Date.parse(next.publishedAt) > nowMs) return false;
  if (!previous) return true;
  const wasPublished =
    previous.status === 'published' &&
    Boolean(previous.publishedAt) &&
    Date.parse(previous.publishedAt!) <= nowMs;
  if (!wasPublished) return true;
  return (
    previous.title !== next.title ||
    previous.episodeNumber !== next.episodeNumber ||
    previous.coverUrl !== next.coverUrl ||
    previous.category !== next.category
  );
}

export async function mutateEpisode(
  request: Request,
  db: D1Database,
  actor: Actor,
  id?: string,
  media?: EpisodeMutationContext,
) {
  const respond = async (row: EpisodeRow, status = 200) =>
    json(
      {
        episode: hasScope(actor, 'episodes:read')
          ? (await hydrateEpisodes(db, [row]))[0]
          : { id: row.id, version: row.version },
      },
      status,
    );
  if (
    !['POST', 'PUT', 'PATCH', 'DELETE'].includes(request.method) ||
    (request.method !== 'POST' && !id) ||
    (request.method === 'POST' && id)
  )
    throw new HttpError(405, '不支持这个请求方式');
  requireScope(actor, request.method === 'DELETE' ? 'episodes:delete' : 'episodes:write');
  const current = id
    ? await db
        .prepare(`SELECT ${EPISODE_COLS}, ${EPISODE_AUDIO_META_COLS} FROM episodes WHERE id = ?`)
        .bind(id)
        .first<EpisodeRow & PersistedAudioMeta>()
    : null;
  if (id && !current) throw new HttpError(404, '这期节目不存在');
  if (request.method === 'PATCH') {
    const input = await readJson(request, episodeDisplaySchema);
    const row = await db
      .prepare(
        `UPDATE episodes SET featured = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ? RETURNING ${EPISODE_COLS}`,
      )
      .bind(Number(input.featured), new Date().toISOString(), id, input.version)
      .first<EpisodeRow>();
    if (!row) throw new HttpError(409, '节目已被修改，请刷新后重试');
    return respond(row);
  }
  if (current?.sourceProductionId)
    throw new HttpError(409, '这期节目由制作流程管理，请进入制作任务修改和重新审核');
  if (request.method === 'DELETE') {
    if (!id) throw new HttpError(404, '这期节目不存在');
    const version = versionQuery(request, '请提供节目版本');
    const deleted = await db
      .prepare(
        'DELETE FROM episodes WHERE id = ? AND version = ? AND source_production_id IS NULL RETURNING id',
      )
      .bind(id, version)
      .first<{ id: string }>();
    if (!deleted) throw new HttpError(409, '节目已被修改，请刷新后重试');
    await deleteHolderEpisodeNumberClaims(db, 'episode', id).run();
    return new Response(null, { status: 204 });
  }
  const input = (await readJson(
    request,
    id ? episodeUpdateSchema : episodeCreateSchema,
    512000,
  )) as EpisodeInput;
  if (
    input.status === 'published' ||
    current?.status === 'published' ||
    input.publishedAt !== (current?.publishedAt ?? null)
  )
    requireScope(actor, 'episodes:publish');
  await getCategory(db, input.category);
  const nowDate = new Date();
  const now = nowDate.toISOString();
  const writeId = crypto.randomUUID();
  const audioMeta = await resolveEpisodeAudioMeta(input.audioUrl, current, media);
  if (id && current) {
    const episodeNumber = await resolveEpisodePatchEpisodeNumber(
      db,
      { id: current.id, category: current.category, episodeNumber: current.episodeNumber },
      { category: input.category, episodeNumber: input.episodeNumber },
    );
    const claimChanged = current.category !== input.category || current.episodeNumber !== episodeNumber;
    const expectedVersion = (input as EpisodeUpdate).version;
    const statements = [
      db
        .prepare(
          `UPDATE episodes SET slug = ?, episode_number = ?, title = ?, summary = ?, transcript = ?,
            lead = ?, research_note = ?, credits = ?, body = ?, cover_url = ?, category = ?, tags = ?, seo = ?,
            duration_seconds = ?, audio_url = ?, status = ?, featured = ?, published_at = ?,
            audio_size_bytes = ?, audio_mime_type = ?, audio_meta_url = ?,
            updated_at = ?, write_id = ?, version = version + 1
          WHERE id = ? AND version = ? AND source_production_id IS NULL`,
        )
        .bind(
          ...episodeValues(input, episodeNumber),
          audioMeta.audioSizeBytes,
          audioMeta.audioMimeType,
          audioMeta.audioMetaUrl,
          now,
          writeId,
          id,
          expectedVersion,
        ),
      ...childStatements(db, id, { topics: input.topics, mentions: input.mentions }, { writeId }),
      ...(claimChanged
        ? episodeClaimReplaceStatements(db, id, expectedVersion + 1, writeId, input.category, episodeNumber)
        : []),
    ];
    try {
      const results = await db.batch(statements);
      if (results[0].meta.changes !== 1) throw new HttpError(409, '节目已被修改，请刷新后重试');
      const row = await db
        .prepare(`SELECT ${EPISODE_COLS} FROM episodes WHERE id = ?`)
        .bind(id)
        .first<EpisodeRow>();
      if (!row) throw new HttpError(409, '节目已被修改，请刷新后重试');
      if (episodeArtworkChanged(current, row, nowDate.getTime())) media?.onArtAffectingMutation?.(row.id);
      return respond(row);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (isUniqueConflict(error)) throw new HttpError(409, '该栏目下已有相同期数或链接名称');
      /* v8 ignore next */
      throw error;
    }
  }
  const newId = crypto.randomUUID();
  const row = await batchInsertWithEpisodeNumberClaim<EpisodeRow>(
    db,
    input.category,
    newId,
    (episodeNumber) => ({
      statement: db
        .prepare(
          `INSERT INTO episodes (slug, episode_number, title, summary, transcript, lead, research_note,
            credits, body, cover_url, category, tags, seo, duration_seconds, audio_url, status, featured,
            published_at, audio_size_bytes, audio_mime_type, audio_meta_url, created_at, updated_at, write_id, id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING ${EPISODE_COLS}`,
        )
        .bind(
          ...episodeValues(input, episodeNumber),
          audioMeta.audioSizeBytes,
          audioMeta.audioMimeType,
          audioMeta.audioMetaUrl,
          now,
          now,
          writeId,
          newId,
        ),
    }),
    input.episodeNumber,
  );
  await db.batch(childStatements(db, newId, { topics: input.topics, mentions: input.mentions }, { writeId }));
  if (episodeArtworkChanged(null, row, nowDate.getTime())) media?.onArtAffectingMutation?.(row.id);
  return respond(row, 201);
}
