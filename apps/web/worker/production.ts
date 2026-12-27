import { AudioError, hasScope, mergePromptSlots } from '@his-fm/contracts';
import {
  type Actor,
  briefCreateSchema,
  type Production,
  productionActionSchema,
  productionAudioBindSchema,
  productionPatchSchema,
  publicationSchema,
  resolveEpisodePublishedAt,
} from '../src/shared/production';
import {
  adoptProductionAudioUpload,
  PRODUCTION_AUDIO_MAX_DURATION_SECONDS,
  type ProductionAudioMime,
  productionAudioExtension,
  productionAudioObjectKey,
  storeUploadedProductionAudio,
} from './audio';
import { categoryFence, getCategory } from './categories';
import {
  batchInsertWithEpisodeNumberClaim,
  deleteHolderEpisodeNumberClaims,
  publishSnapshotClaimSyncStatements,
  resolveProductionPatchEpisodeNumber,
} from './episode-numbering';
import { childStatements } from './episodes';
import { normalizePersistedAudioMetadata } from './feed';
import { HttpError, isUniqueConflict, json, readBytes, readJson, requireScope, versionQuery } from './http';
import { rasterType } from './media-validation';
import {
  applyAction,
  applyPatch,
  editAssets,
  productionPrompts,
  requireFinalAssets,
  requireStage,
} from './production-model';
import {
  appendEvent,
  getProduction,
  hydrateProduction,
  mediaUrl,
  nextVersion,
  projectProduction,
  updateProduction,
  updateStatement,
} from './production-store';
import { getPromptSlotTable } from './prompt-slots';

async function requireAssetEditable(
  db: D1Database,
  id: string,
  expectedVersion: number,
  actor: Actor,
  requireApprovedScript = false,
) {
  requireScope(actor, 'productions:write');
  requireScope(actor, 'storage:write');
  const current = await getProduction(db, id);
  if (current.version !== expectedVersion) throw new HttpError(409, '内容已更新，请刷新后重试');
  if (requireApprovedScript) requireStage(current, 'production', 'final_review', 'ready');
  editAssets(current, actor);
  if (
    requireApprovedScript &&
    (!current.approvals.brief || !current.approvals.script || !current.transcript.trim())
  )
    throw new HttpError(409, '请先确认当前逐字稿');
  return current;
}

async function uploadCover(request: Request, env: Env, id: string, actor: Actor) {
  const expectedVersion = versionQuery(request);
  const current = await requireAssetEditable(env.DB, id, expectedVersion, actor);
  const bytes = await readBytes(request, 8 * 1024 * 1024);
  const type = rasterType(bytes);
  if (request.headers.get('Content-Type')?.split(';')[0] !== type.mime)
    throw new HttpError(415, '图片类型与文件内容不一致');
  const key = `productions/${id}/cover-${current.scriptVersion}-${crypto.randomUUID()}.${type.extension}`;
  const object = await env.MEDIA.put(key, bytes, {
    httpMetadata: { contentType: type.mime, cacheControl: 'public, max-age=31536000, immutable' },
    onlyIf: { etagDoesNotMatch: '*' },
  });
  if (!object) throw new HttpError(409, '素材路径已存在，请重试');
  try {
    return await updateProduction(
      env.DB,
      id,
      actor,
      'upload_cover',
      (p) => ({
        ...editAssets(p, actor),
        assets: {
          ...p.assets,
          cover: {
            key,
            url: mediaUrl(env, key),
            mimeType: type.mime,
            size: bytes.length,
            scriptVersion: p.scriptVersion,
            createdAt: new Date().toISOString(),
          },
        },
      }),
      { expectedVersion },
    );
  } catch (error) {
    await env.MEDIA.delete(key);
    throw error;
  }
}

async function attachAudio(
  env: Env,
  id: string,
  actor: Actor,
  expectedVersion: number,
  key: string,
  stored: { size: number; durationSeconds: number; mimeType: ProductionAudioMime },
) {
  return updateProduction(
    env.DB,
    id,
    actor,
    'upload_audio',
    (p) => ({
      ...editAssets(p, actor),
      assets: {
        ...p.assets,
        audio: {
          key,
          url: mediaUrl(env, key),
          mimeType: stored.mimeType,
          size: stored.size,
          scriptVersion: p.scriptVersion,
          createdAt: new Date().toISOString(),
          durationSeconds: stored.durationSeconds,
          source: 'upload',
        },
      },
    }),
    { expectedVersion },
  );
}

async function uploadAudio(request: Request, env: Env, id: string, actor: Actor) {
  const expectedVersion = versionQuery(request);
  const current = await requireAssetEditable(env.DB, id, expectedVersion, actor, true);
  const contentType = request.headers.get('Content-Type')?.split(';')[0];
  if (contentType !== 'audio/wav' && contentType !== 'audio/mpeg')
    throw new HttpError(415, '请上传 WAV 或 MP3 音频');
  const key = productionAudioObjectKey(
    id,
    current.scriptVersion,
    undefined,
    productionAudioExtension(contentType),
  );
  let stored: Awaited<ReturnType<typeof storeUploadedProductionAudio>>;
  try {
    stored = await storeUploadedProductionAudio(
      request,
      env.MEDIA,
      key,
      PRODUCTION_AUDIO_MAX_DURATION_SECONDS,
      contentType,
    );
  } catch (error) {
    if (error instanceof AudioError) throw new HttpError(400, error.message);
    throw error;
  }
  try {
    return await attachAudio(env, id, actor, expectedVersion, key, stored);
  } catch (error) {
    await env.MEDIA.delete(key);
    throw error;
  }
}

async function bindAudio(request: Request, env: Env, id: string, actor: Actor) {
  requireScope(actor, 'productions:write');
  requireScope(actor, 'storage:write');
  const input = await readJson(request, productionAudioBindSchema);
  const current = await requireAssetEditable(env.DB, id, input.version, actor, true);
  let adopted: Awaited<ReturnType<typeof adoptProductionAudioUpload>>;
  try {
    adopted = await adoptProductionAudioUpload(env.MEDIA, id, current.scriptVersion, input.key);
  } catch (error) {
    if (error instanceof AudioError)
      throw new HttpError(
        error.message.includes('不存在') ? 404 : /已存在|不匹配/.test(error.message) ? 409 : 400,
        error.message,
      );
    throw error;
  }
  let attached: Production;
  try {
    attached = await attachAudio(env, id, actor, input.version, adopted.key, adopted.stored);
  } catch (error) {
    if (input.key.startsWith('uploads/')) await env.MEDIA.delete(adopted.key);
    throw error;
  }
  if (input.key.startsWith('uploads/')) {
    await env.MEDIA.delete(input.key).catch((error: unknown) => {
      console.error(
        JSON.stringify({ event: 'staging_audio_delete_failed', key: input.key, message: String(error) }),
      );
    });
  }
  return attached;
}

export async function publishProduction(
  db: D1Database,
  production: Production,
  input: ReturnType<typeof publicationSchema.parse>,
  actor: Actor,
  correction = false,
) {
  requireScope(actor, 'publications:write');
  requireStage(production, 'ready');
  requireFinalAssets(production);
  if (!production.approvals.final) throw new HttpError(409, '请先完成成品确认');
  if (new Date(input.publishedAt).getTime() > Date.now())
    throw new HttpError(400, '请填写实际已经发布的时间');
  if (input.platform !== 'site') {
    const hostname = new URL(input.url).hostname.toLowerCase();
    const host = input.platform === 'wechat' ? 'mp.weixin.qq.com' : 'xiaoyuzhoufm.com';
    if (hostname !== host && !hostname.endsWith(`.${host}`))
      throw new HttpError(400, '发布链接与所选平台不一致');
  }
  const previous = production.publications.filter((r) => r.platform === input.platform);
  if (correction ? !previous.length : previous.length)
    throw new HttpError(correction ? 404 : 409, correction ? '发布记录不存在' : '请使用发布记录修正接口');
  const next = nextVersion(
    appendEvent(
      {
        ...production,
        publications: [
          ...production.publications.filter((r) => r.platform !== input.platform),
          {
            platform: input.platform,
            url: input.platform === 'site' ? '' : input.url,
            publishedAt: input.publishedAt,
            confirmedAt: new Date().toISOString(),
            confirmedBy: actor.name,
            version: input.version,
          },
        ],
      },
      actor,
      `${correction ? 'correct' : 'record'}_publication:${input.platform}`,
      JSON.stringify({ previous, input }),
    ),
    input.version,
  );
  const publishedAt = resolveEpisodePublishedAt(next.publications) ?? input.publishedAt;
  const seo = next.seo === undefined ? null : JSON.stringify(next.seo);
  const writeId = crypto.randomUUID();
  const audioMeta = normalizePersistedAudioMetadata(
    next.assets.audio?.url ?? null,
    next.assets.audio?.size,
    next.assets.audio?.mimeType,
    next.assets.audio?.key ?? null,
  );
  const snapshot = db
    .prepare(
      `INSERT INTO episodes (id, slug, episode_number, title, summary, transcript, lead, research_note, credits, body, cover_url, category, tags, seo, duration_seconds, audio_url, audio_size_bytes, audio_mime_type, audio_meta_url, status, featured, published_at, created_at, updated_at, source_production_id, write_id, version)
      SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, '{}'), ?, ?, ?, ?, ?, 'published', 0, ?, ?, ?, ?, ?, 1
      WHERE EXISTS (SELECT 1 FROM productions WHERE id = ? AND version = ? AND json_extract(data, '$.events[#-1].id') = ?)
      ON CONFLICT(source_production_id) DO UPDATE SET slug = excluded.slug, episode_number = excluded.episode_number, title = excluded.title, summary = excluded.summary, transcript = excluded.transcript, lead = excluded.lead, research_note = excluded.research_note, credits = excluded.credits, body = excluded.body, cover_url = excluded.cover_url, category = excluded.category, tags = excluded.tags, seo = COALESCE(?, episodes.seo), duration_seconds = excluded.duration_seconds, audio_url = excluded.audio_url, audio_size_bytes = excluded.audio_size_bytes, audio_mime_type = excluded.audio_mime_type, audio_meta_url = excluded.audio_meta_url, status = excluded.status, published_at = excluded.published_at, updated_at = excluded.updated_at, write_id = excluded.write_id, version = episodes.version + 1`,
    )
    .bind(
      next.id,
      next.slug,
      next.episodeNumber,
      next.title,
      next.summary,
      next.transcript,
      next.lead ?? '',
      next.researchNote ?? '',
      next.credits ?? '',
      next.body ?? '',
      next.assets.cover?.url,
      next.category,
      JSON.stringify(next.tags),
      seo,
      next.assets.audio?.durationSeconds,
      next.assets.audio?.url,
      audioMeta.audioSizeBytes,
      audioMeta.audioMimeType,
      audioMeta.audioMetaUrl,
      publishedAt,
      next.createdAt,
      next.updatedAt,
      next.id,
      writeId,
      next.id,
      next.version,
      next.events.at(-1)?.id,
      seo,
    );
  try {
    const results = await db.batch([
      categoryFence(db, next.category),
      updateStatement(db, next, input.version, writeId),
      snapshot,
      ...childStatements(
        db,
        next.id,
        { topics: next.topics ?? [], mentions: next.mentions ?? [] },
        { productionId: next.id, writeId },
      ),
      ...publishSnapshotClaimSyncStatements(
        db,
        next.id,
        next.version,
        writeId,
        next.category,
        next.episodeNumber,
      ),
    ]);
    if (results[1]?.meta.changes !== 1) throw new HttpError(409, '内容已更新，请刷新后重新确认发布');
  } catch (error) {
    if (isUniqueConflict(error)) throw new HttpError(409, '公开节目存在相同链接名称或记录标识，尚未登记发布');
    throw error;
  }
  return next;
}

async function withdrawPublication(
  db: D1Database,
  production: Production,
  platform: string,
  version: number,
  actor: Actor,
) {
  requireScope(actor, 'publications:delete');
  const previous = production.publications.filter((r) => r.platform === platform);
  if (!previous.length) throw new HttpError(404, '发布记录不存在');
  const next = nextVersion(
    appendEvent(
      { ...production, publications: production.publications.filter((r) => r.platform !== platform) },
      actor,
      `withdraw_publication:${platform}`,
      JSON.stringify({ previous }),
    ),
    version,
  );
  const publishedAt = resolveEpisodePublishedAt(next.publications);
  const results = await db.batch([
    updateStatement(db, next, version, crypto.randomUUID()),
    db
      .prepare(
        `UPDATE episodes SET status = ?, published_at = ?, updated_at = ?, version = version + 1
        WHERE source_production_id = ? AND EXISTS (
          SELECT 1 FROM productions WHERE id = ? AND version = ? AND json_extract(data, '$.events[#-1].id') = ?
        )`,
      )
      .bind(
        publishedAt ? 'published' : 'draft',
        publishedAt,
        next.updatedAt,
        next.id,
        next.id,
        next.version,
        next.events.at(-1)?.id,
      ),
  ]);
  if (results[0]?.meta.changes !== 1) throw new HttpError(409, '内容已更新，请刷新后重试');
  return next;
}

export async function routeProductions(
  request: Request,
  env: Env,
  path: string,
  actor: Actor,
): Promise<Response | null> {
  const respond = (production: Production, status = 200) =>
    json({ production: projectProduction(production, actor) }, status);
  if (path === '/productions') {
    if (request.method === 'GET') {
      requireScope(actor, 'productions:read');
      const { results } = await env.DB.prepare('SELECT data FROM productions ORDER BY updated_at DESC').all<{
        data: string;
      }>();
      return json({
        productions: results.map((row) =>
          projectProduction(hydrateProduction(JSON.parse(row.data) as Production), actor),
        ),
      });
    }
    if (request.method === 'POST') {
      requireScope(actor, 'productions:write');
      const brief = await readJson(request, briefCreateSchema);
      await getCategory(env.DB, brief.category);
      const now = new Date().toISOString();
      const id = crypto.randomUUID();
      const production = await batchInsertWithEpisodeNumberClaim<Production>(
        env.DB,
        brief.category,
        id,
        (episodeNumber) => {
          const record = appendEvent(
            {
              ...brief,
              mentions: brief.mentions ?? [],
              episodeNumber,
              id,
              version: 1,
              stage: 'draft',
              transcript: '',
              scriptVersion: 0,
              summary: '',
              lead: '',
              researchNote: '',
              credits: '',
              body: '',
              topics: [],
              assets: { cover: null, audio: null },
              approvals: { brief: null, script: null, final: null },
              publications: [],
              events: [],
              createdAt: now,
              updatedAt: now,
            },
            actor,
            'create',
          );
          return {
            value: record,
            statement: env.DB.prepare(
              'INSERT INTO productions (id, version, stage, data, created_at, updated_at, write_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
            ).bind(
              record.id,
              record.version,
              record.stage,
              JSON.stringify(record),
              now,
              now,
              crypto.randomUUID(),
            ),
          };
        },
        brief.episodeNumber,
        { holderKind: 'production', prefix: [categoryFence(env.DB, brief.category)] },
      );
      return respond(production, 201);
    }
    throw new HttpError(405, '不支持这个请求方式');
  }
  const match = path.match(
    /^\/productions\/([^/]+)(?:\/(actions|prompts|assets\/(?:cover|audio(?:\/bind)?)|publications(?:\/(?:site|wechat|xiaoyuzhou))?))?$/,
  );
  if (!match) return null;
  const [, id, op] = match;
  if (op === 'assets/cover' && request.method === 'PUT')
    return respond(await uploadCover(request, env, id, actor));
  if (op === 'assets/audio/bind' && request.method === 'POST')
    return respond(await bindAudio(request, env, id, actor));
  if (op === 'assets/audio' && request.method === 'PUT')
    return respond(await uploadAudio(request, env, id, actor));
  if ((op === 'assets/cover' || op === 'assets/audio') && request.method === 'DELETE') {
    requireScope(actor, 'productions:write');
    requireScope(actor, 'storage:write');
    const asset = op === 'assets/cover' ? 'cover' : 'audio';
    return respond(
      await updateProduction(
        env.DB,
        id,
        actor,
        `detach_${asset}`,
        (p) => ({ ...editAssets(p, actor), assets: { ...p.assets, [asset]: null } }),
        { expectedVersion: versionQuery(request) },
      ),
    );
  }
  if (op === 'actions' && request.method === 'POST') {
    const action = await readJson(request, productionActionSchema);
    let patch: {
      merged: NonNullable<typeof action.changes> & { episodeNumber: number };
      keys: string[];
    } | null = null;
    if (action.changes) {
      const episodeNumber = await resolveProductionPatchEpisodeNumber(
        env.DB,
        await getProduction(env.DB, id),
        action.changes,
      );
      patch = { merged: { ...action.changes, episodeNumber }, keys: Object.keys(action.changes) };
    }
    return respond(
      await updateProduction(
        env.DB,
        id,
        actor,
        action.action,
        (current) =>
          applyAction(patch ? applyPatch(current, patch.merged, actor, patch.keys) : current, action, actor),
        { expectedVersion: action.version, feedback: action.feedback },
      ),
    );
  }
  if (op === 'publications' && request.method === 'POST') {
    requireScope(actor, 'publications:write');
    return respond(
      await publishProduction(
        env.DB,
        await getProduction(env.DB, id),
        await readJson(request, publicationSchema),
        actor,
      ),
    );
  }
  if (op === 'publications' && request.method === 'GET') {
    requireScope(actor, 'publications:read');
    return json({ publications: (await getProduction(env.DB, id)).publications });
  }
  if (op?.startsWith('publications/')) {
    const platform = op.split('/')[1];
    if (request.method === 'PATCH') {
      requireScope(actor, 'publications:write');
      const input = await readJson(request, publicationSchema);
      if (input.platform !== platform) throw new HttpError(400, '发布平台与路径不一致');
      return respond(await publishProduction(env.DB, await getProduction(env.DB, id), input, actor, true));
    }
    if (request.method === 'DELETE') {
      requireScope(actor, 'publications:delete');
      return respond(
        await withdrawPublication(
          env.DB,
          await getProduction(env.DB, id),
          platform,
          versionQuery(request),
          actor,
        ),
      );
    }
  }
  if (op === 'prompts' && request.method === 'GET') {
    requireScope(actor, 'productions:read');
    requireScope(actor, 'prompts:read');
    const production = await getProduction(env.DB, id);
    const [channelSlots, categorySlots] = await Promise.all([
      getPromptSlotTable(env.DB),
      getPromptSlotTable(env.DB, production.category),
    ]);
    return json(
      productionPrompts(
        {
          ...production,
          events: production.events.filter(
            (e) => hasScope(actor, 'publications:read') || !e.action.includes('publication:'),
          ),
        },
        mergePromptSlots(channelSlots.slots, categorySlots.slots),
      ),
    );
  }
  if (op) throw new HttpError(405, '不支持这个请求方式');
  if (request.method === 'GET') {
    requireScope(actor, 'productions:read');
    const production = await getProduction(env.DB, id);
    return json({
      production: projectProduction(production, actor),
      categoryProfile: await getCategory(env.DB, production.category),
    });
  }
  if (request.method === 'PUT') {
    requireScope(actor, 'productions:write');
    const { version, ...fields } = await readJson(request, productionPatchSchema);
    const episodeNumber = await resolveProductionPatchEpisodeNumber(
      env.DB,
      await getProduction(env.DB, id),
      fields,
    );
    return respond(
      await updateProduction(
        env.DB,
        id,
        actor,
        'edit',
        (p) => applyPatch(p, { ...fields, episodeNumber }, actor, Object.keys(fields)),
        { expectedVersion: version },
      ),
    );
  }
  if (request.method === 'DELETE') {
    requireScope(actor, 'productions:delete');
    const version = versionQuery(request);
    const production = await getProduction(env.DB, id);
    if (
      production.publications.length ||
      production.events.some((event) => event.action.includes('publication:'))
    )
      throw new HttpError(409, '已登记发布的制作任务不能删除');
    const deleted = await env.DB.prepare(
      "DELETE FROM productions WHERE id = ? AND version = ? AND json_array_length(data, '$.publications') = 0 AND NOT EXISTS (SELECT 1 FROM episodes WHERE source_production_id = productions.id) RETURNING id",
    )
      .bind(id, version)
      .first();
    if (!deleted) throw new HttpError(409, '内容已更新，请刷新后重试');
    await deleteHolderEpisodeNumberClaims(env.DB, 'production', id).run();
    return new Response(null, { status: 204 });
  }
  throw new HttpError(405, '不支持这个请求方式');
}
