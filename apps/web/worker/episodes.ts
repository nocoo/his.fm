import { hasScope } from '@his-fm/contracts';
import type { z } from 'zod';
import {
  type Episode,
  type EpisodeInput,
  type EpisodeTopic,
  episodeCreateSchema,
  episodeDisplaySchema,
  episodeUpdateSchema,
  type PublicEpisode,
  type PublicEpisodeSummary,
  projectPublicEpisode,
  projectPublicEpisodeSummary,
} from '../src/shared/episode';
import { withShareArtwork } from '../src/shared/episode-art';
import type { Mention } from '../src/shared/mentions';
import type { Actor } from '../src/shared/production';
import { filterIndexableEpisodes } from '../src/shared/public-index';
import { parseSeoOverride } from '../src/shared/seo';
import { getCategory } from './categories';
import {
  batchInsertWithEpisodeNumberClaim,
  deleteHolderEpisodeNumberClaims,
  episodeClaimReplaceStatements,
  resolveEpisodePatchEpisodeNumber,
} from './episode-numbering';
import { HttpError, isUniqueConflict, json, readJson, requireScope, versionQuery } from './http';
import { getSiteSeo } from './seo-store';

type EpisodeUpdate = z.infer<typeof episodeUpdateSchema>;

type EpisodeRow = {
  id: string;
  version: number;
  source_production_id: string | null;
  slug: string;
  episode_number: number;
  title: string;
  summary: string;
  transcript: string;
  lead: string;
  research_note: string;
  credits: string;
  body: string;
  cover_url: string;
  category: string;
  tags: string;
  seo: string;
  duration_seconds: number;
  audio_url: string | null;
  status: Episode['status'];
  featured: number;
  published_at: string | null;
  created_at: string;
  updated_at: string;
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

function fromRow(row: EpisodeRow): Episode {
  return {
    id: row.id,
    version: row.version,
    sourceProductionId: row.source_production_id,
    slug: row.slug,
    episodeNumber: row.episode_number,
    title: row.title,
    summary: row.summary,
    transcript: row.transcript,
    lead: row.lead,
    researchNote: row.research_note,
    credits: row.credits,
    body: row.body,
    topics: [],
    mentions: [],
    coverUrl: row.cover_url,
    category: row.category,
    tags: JSON.parse(row.tags),
    seo: parseSeoOverride(row.seo),
    durationSeconds: row.duration_seconds,
    audioUrl: row.audio_url,
    status: row.status,
    featured: Boolean(row.featured),
    publishedAt: row.published_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function hydrateEpisodes(db: D1Database, rows: EpisodeRow[]): Promise<Episode[]> {
  if (!rows.length) return [];
  const ids = rows.map((row) => row.id);
  const placeholders = ids.map(() => '?').join(', ');
  const [topicResult, mentionResult] = await db.batch<TopicRow | MentionRow>([
    db
      .prepare(
        `SELECT episode_id, title, detail, source_urls FROM episode_topics WHERE episode_id IN (${placeholders}) ORDER BY episode_id, position`,
      )
      .bind(...ids),
    db
      .prepare(
        `SELECT episode_id, name, description, url FROM episode_mentions WHERE episode_id IN (${placeholders}) ORDER BY episode_id, position`,
      )
      .bind(...ids),
  ]);
  const topics = new Map<string, EpisodeTopic[]>();
  const mentions = new Map<string, Mention[]>();
  for (const row of topicResult.results as TopicRow[]) {
    const list = topics.get(row.episode_id) ?? [];
    list.push({ title: row.title, detail: row.detail, sourceUrls: JSON.parse(row.source_urls) as string[] });
    topics.set(row.episode_id, list);
  }
  for (const row of mentionResult.results as MentionRow[]) {
    const list = mentions.get(row.episode_id) ?? [];
    list.push({ name: row.name, description: row.description, ...(row.url ? { url: row.url } : {}) });
    mentions.set(row.episode_id, list);
  }
  return rows.map((row) => ({
    ...fromRow(row),
    topics: topics.get(row.id) ?? [],
    mentions: mentions.get(row.id) ?? [],
  }));
}

export async function readPublishedEpisodes(db: D1Database): Promise<Episode[]> {
  const result = await db
    .prepare(
      "SELECT * FROM episodes WHERE status = 'published' AND published_at <= ? ORDER BY published_at DESC, episode_number DESC",
    )
    .bind(new Date().toISOString())
    .all<EpisodeRow>();
  return hydrateEpisodes(db, result.results);
}

export async function listPublishedEpisodeSummaries(
  db: D1Database,
  origin = 'https://his.fm',
): Promise<PublicEpisodeSummary[]> {
  const { version: _v, updatedAt: _a, updatedBy: _b, ...seo } = await getSiteSeo(db);
  return filterIndexableEpisodes(await readPublishedEpisodes(db), origin, seo).map(
    projectPublicEpisodeSummary,
  );
}

export async function listAllEpisodes(db: D1Database, actor?: Actor): Promise<Episode[]> {
  if (!actor) throw new HttpError(403, 'Missing scope: episodes:read');
  requireScope(actor, 'episodes:read');
  const result = await db
    .prepare('SELECT * FROM episodes ORDER BY updated_at DESC, episode_number DESC')
    .all<EpisodeRow>();
  return hydrateEpisodes(db, result.results);
}

export async function getEpisode(
  db: D1Database,
  key: string,
  publishedOnly: boolean,
  actor?: Actor,
  options: { category?: string; origin?: string } = {},
): Promise<Episode | PublicEpisode> {
  const origin = options.origin ?? 'https://his.fm';
  if (!publishedOnly) {
    if (!actor) throw new HttpError(403, 'Missing scope: episodes:read');
    requireScope(actor, 'episodes:read');
    const row = await db.prepare('SELECT * FROM episodes WHERE id = ?').bind(key).first<EpisodeRow>();
    if (!row) throw new HttpError(404, '这期节目不存在');
    return (await hydrateEpisodes(db, [row]))[0];
  }
  const target = options.category
    ? { category: await resolveCategoryAlias(db, options.category), slug: key }
    : await findPublishedEpisodeBySlug(db, key);
  const row = target
    ? await db
        .prepare(
          "SELECT * FROM episodes WHERE category = ? AND slug = ? AND status = 'published' AND published_at <= ?",
        )
        .bind(target.category, target.slug, new Date().toISOString())
        .first<EpisodeRow>()
    : null;
  if (!row) throw new HttpError(404, '这期节目不存在');
  const [[episode], site, categories] = await Promise.all([
    hydrateEpisodes(db, [row]),
    getSiteSeo(db),
    db.prepare('SELECT id, name FROM categories').all<{ id: string; name: string }>(),
  ]);
  const categoryName = categories.results.find((c) => c.id === episode.category)?.name ?? episode.category;
  return withShareArtwork(projectPublicEpisode(episode, origin, { site, categoryName }), origin);
}

/** When a fence is given, the rows only change for the snapshot that fence produced. */
export function childStatements(
  db: D1Database,
  id: string,
  input: { topics?: EpisodeTopic[]; mentions?: Mention[] },
  fence?: { productionId: string },
) {
  const guard = fence ? ' AND EXISTS (SELECT 1 FROM episodes WHERE id = ? AND source_production_id = ?)' : '';
  const insertGuard = fence
    ? ' WHERE EXISTS (SELECT 1 FROM episodes WHERE id = ? AND source_production_id = ?)'
    : '';
  const gp = fence ? [id, fence.productionId] : [];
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

export async function mutateEpisode(request: Request, db: D1Database, actor: Actor, id?: string) {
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
    ? await db.prepare('SELECT * FROM episodes WHERE id = ?').bind(id).first<EpisodeRow>()
    : null;
  if (id && !current) throw new HttpError(404, '这期节目不存在');
  if (request.method === 'PATCH') {
    const input = await readJson(request, episodeDisplaySchema);
    const row = await db
      .prepare(
        'UPDATE episodes SET featured = ?, version = version + 1, updated_at = ? WHERE id = ? AND version = ? RETURNING *',
      )
      .bind(Number(input.featured), new Date().toISOString(), id, input.version)
      .first<EpisodeRow>();
    if (!row) throw new HttpError(409, '节目已被修改，请刷新后重试');
    return respond(row);
  }
  if (current?.source_production_id)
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
    input.publishedAt !== (current?.published_at ?? null)
  )
    requireScope(actor, 'episodes:publish');
  await getCategory(db, input.category);
  const now = new Date().toISOString();
  const writeId = crypto.randomUUID();
  if (id && current) {
    const episodeNumber = await resolveEpisodePatchEpisodeNumber(
      db,
      { id: current.id, category: current.category, episodeNumber: current.episode_number },
      { category: input.category, episodeNumber: input.episodeNumber },
    );
    const claimChanged = current.category !== input.category || current.episode_number !== episodeNumber;
    const expectedVersion = (input as EpisodeUpdate).version;
    const statements = [
      db
        .prepare(
          `UPDATE episodes SET slug = ?, episode_number = ?, title = ?, summary = ?, transcript = ?,
            lead = ?, research_note = ?, credits = ?, body = ?, cover_url = ?, category = ?, tags = ?, seo = ?,
            duration_seconds = ?, audio_url = ?, status = ?, featured = ?, published_at = ?,
            updated_at = ?, write_id = ?, version = version + 1
          WHERE id = ? AND version = ? AND source_production_id IS NULL`,
        )
        .bind(...episodeValues(input, episodeNumber), now, writeId, id, expectedVersion),
      ...childStatements(db, id, { topics: input.topics, mentions: input.mentions }),
      ...(claimChanged
        ? episodeClaimReplaceStatements(db, id, expectedVersion + 1, writeId, input.category, episodeNumber)
        : []),
    ];
    try {
      const results = await db.batch(statements);
      if (results[0].meta.changes !== 1) throw new HttpError(409, '节目已被修改，请刷新后重试');
      const row = await db.prepare('SELECT * FROM episodes WHERE id = ?').bind(id).first<EpisodeRow>();
      if (!row) throw new HttpError(409, '节目已被修改，请刷新后重试');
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
            published_at, created_at, updated_at, write_id, id)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
        )
        .bind(...episodeValues(input, episodeNumber), now, now, writeId, newId),
    }),
    input.episodeNumber,
  );
  await db.batch(childStatements(db, newId, { topics: input.topics, mentions: input.mentions }));
  return respond(row, 201);
}
