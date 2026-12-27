import { Buffer } from 'node:buffer';
import { themeCoverFrameSrc } from '../src/brand/themes';
import type { ThemeId } from '../src/shared/appearance';
import {
  composeCoverSvg,
  composeShareSvg,
  coverArtwork,
  coverDesignSize,
  coverText,
} from '../src/shared/cover-composition';
import { type ArtRecord, artLocation } from '../src/shared/episode-art';
import type { Production } from '../src/shared/production';
import { getAppearance } from './appearance';
import { readAssetSvg, readCoverSourceStream } from './cover';
import { loadCoverFonts } from './cover-fonts';
import { HttpError, json, readBytes } from './http';
import { streamMedia } from './media';
import { coverDimensions } from './media-validation';

export const episodeArtRoute = /^\/episodes\/([^/]+)\/(art|share)\.jpg$/;
const maxSourceBytes = 20_000_000;
type ArtResult = { object: R2Object; source: 'r2-hit' | 'rendered' };
const pendingRenders = new Map<string, Promise<ArtResult>>();
let renderTail = Promise.resolve();

export async function routeEpisodeArt(
  request: Request,
  env: Env,
  encodedId: string,
  kind: 'art' | 'share',
  ctx?: ExecutionContext,
): Promise<Response> {
  if (!['GET', 'HEAD'].includes(request.method)) throw new HttpError(405, '节目图片只支持 GET 或 HEAD');
  const url = new URL(request.url);
  const params = [...url.searchParams];
  const sizeValue = url.searchParams.get('size') ?? '1400';
  const size = Number(sizeValue);
  const version = url.searchParams.get('v');
  if (
    (kind === 'share' && url.searchParams.has('size')) ||
    params.some(([key]) => key !== 'size' && key !== 'v') ||
    params.length !== new Set(params.map(([key]) => key)).size ||
    (version !== null && !/^[a-f0-9]{64}$/.test(version)) ||
    !/^\d{4}$/.test(sizeValue) ||
    size < 1400 ||
    size > 3000
  )
    throw new HttpError(400, '方形封面 size 必须为 1400–3000 的整数；分享图不接受参数');
  let id: string;
  try {
    id = decodeURIComponent(encodedId);
  } catch {
    throw new HttpError(400, '节目编号无效');
  }
  const episode = await env.DB.prepare(
    "SELECT e.id, e.title, e.episode_number AS episodeNumber, e.cover_url AS coverUrl, c.name AS categoryName FROM episodes e JOIN categories c ON c.id = e.category WHERE e.id = ? AND e.status = 'published' AND e.published_at <= ?",
  )
    .bind(id, new Date().toISOString())
    .first<Omit<ArtRecord, 'resource'>>();
  if (!episode) throw new HttpError(404, '这期节目不存在');
  const theme = kind === 'art' ? (await getAppearance(env.DB)).theme : null;
  const record: ArtRecord = { ...episode, resource: 'episodes' };
  const location = await artLocation(record, theme, size);
  if (version !== location.version)
    return new Response(null, {
      status: 302,
      headers: { Location: location.url, 'Cache-Control': 'no-store' },
    });
  try {
    const cache =
      env.ENVIRONMENT !== 'local' && typeof caches !== 'undefined'
        ? (caches as CacheStorage & { default: Cache }).default
        : undefined;
    const cacheKey = new Request(request.url);
    const ranged = request.method === 'GET' && request.headers.has('Range');
    const cached = await (ranged ? undefined : cache?.match(cacheKey))?.catch((error: unknown) => {
      console.error(JSON.stringify({ event: 'episode_art_edge_read_failed', message: String(error) }));
    });
    let headers: Headers;
    let metadata: R2Object | undefined;
    if (cached) {
      headers = new Headers(cached.headers);
      const length = headers.get('X-Hisfm-Art-Length');
      if (length) headers.set('Content-Length', length);
      headers.delete('X-Hisfm-Art-Length');
      headers.set('X-Hisfm-Art', 'edge-hit');
    } else {
      const { object, source } = await ensureEpisodeArt(env, url.origin, record, theme, size);
      metadata = object;
      headers = new Headers({
        'Content-Type': 'image/jpeg',
        'Content-Length': String(object.size),
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        ETag: object.httpEtag,
        'Last-Modified': object.uploaded.toUTCString(),
        'X-Hisfm-Art': source,
      });
    }
    headers.set('Accept-Ranges', 'bytes');
    const etags = request.headers.get('If-None-Match');
    const modifiedSince = request.headers.get('If-Modified-Since');
    if (
      etags
        ? etags
            .split(',')
            .some((tag) => tag.trim().replace(/^W\//, '') === headers.get('ETag') || tag.trim() === '*')
        : modifiedSince && Date.parse(modifiedSince) >= Date.parse(headers.get('Last-Modified') ?? '')
    ) {
      await cached?.body?.cancel();
      headers.delete('Content-Length');
      return new Response(null, { status: 304, headers });
    }
    if (ranged && metadata) {
      headers.delete('Content-Length');
      return streamMedia(request, env.MEDIA, metadata, headers);
    }
    if (request.method === 'HEAD') {
      await cached?.body?.cancel();
      return new Response(null, { headers });
    }
    if (cached) return new Response(cached.body, { headers });
    const object = await env.MEDIA.get(location.key);
    if (!object) throw new HttpError(503, '封面缓存暂时不可用，请稍后重试');
    const response = new Response(object.body, { headers });
    if (cache) {
      const entry = response.clone();
      entry.headers.set('X-Hisfm-Art-Length', String(object.size));
      const write = cache.put(cacheKey, entry).catch((error: unknown) => {
        console.error(JSON.stringify({ event: 'episode_art_edge_write_failed', message: String(error) }));
      });
      if (ctx) ctx.waitUntil(write);
      else await write;
    }
    return response;
  } catch (error) {
    if (error instanceof HttpError && error.status === 503)
      return json({ error: error.message }, 503, { 'Retry-After': '1' });
    throw error;
  }
}

export async function ensureEpisodeArt(
  env: Env,
  origin: string,
  episode: ArtRecord,
  theme: ThemeId | null,
  size = 1400,
): Promise<ArtResult> {
  const { key } = await artLocation(episode, theme, size);
  const cached = await env.MEDIA.head(key);
  if (cached) return { object: cached, source: 'r2-hit' };
  const pending = pendingRenders.get(key);
  if (pending) return pending;
  if (pendingRenders.size >= 8) throw new HttpError(503, '封面正在生成，请稍后重试');
  const render = renderTail
    .then(async (): Promise<ArtResult> => {
      const hit = await env.MEDIA.head(key);
      return hit
        ? { object: hit, source: 'r2-hit' }
        : renderEpisodeArt(env, origin, episode, theme, size, key);
    })
    .finally(() => {
      pendingRenders.delete(key);
    });
  pendingRenders.set(key, render);
  renderTail = render.then(
    () => {},
    () => {},
  );
  return render;
}

async function renderEpisodeArt(
  env: Env,
  origin: string,
  episode: ArtRecord,
  theme: ThemeId | null,
  size: number,
  key: string,
): Promise<ArtResult> {
  const width = theme ? size : 1200;
  const height = theme ? size : 630;
  const renderWidth = Math.min(width, 1600);
  const renderHeight = Math.min(height, 1600);
  const { renderCoverJpeg, withCoverRenderLock } = await import('./cover-raster');
  const jpeg = await withCoverRenderLock(async () => {
    const [frame, { fonts, families }, sourceRes] = await Promise.all([
      readAssetSvg(env, origin, theme ? themeCoverFrameSrc(theme) : '/brand/stillwood-wordmark.svg'),
      theme
        ? loadCoverFonts(env, origin, coverText(theme, episode))
        : Promise.resolve({ fonts: [], families: {} }),
      readCoverSourceStream(env, origin, episode.coverUrl, maxSourceBytes, '封面原图不能超过 20 MB'),
    ]);
    try {
      const artwork = theme ? coverArtwork(theme) : null;
      const source = await env.IMAGES.input(sourceRes.body as ReadableStream<Uint8Array>)
        .transform({
          width: artwork ? Math.ceil((renderWidth * artwork.width) / coverDesignSize) : 1600,
          height: artwork ? Math.ceil((renderHeight * artwork.height) / coverDesignSize) : 1600,
          fit: artwork ? 'cover' : 'contain',
        })
        .output({ format: 'image/webp', quality: 95, anim: false });
      const bytes = await readBytes(source.response(), maxSourceBytes);
      const dataUrl = `data:image/webp;base64,${Buffer.from(bytes).toString('base64')}`;
      const svg = theme
        ? composeCoverSvg(theme, episode, dataUrl, frame, families)
        : composeShareSvg(frame, { dataUrl, ...coverDimensions(bytes) });
      let rendered = await renderCoverJpeg(svg, fonts, renderWidth, renderHeight);
      if (width > renderWidth) {
        const output = await env.IMAGES.input(new Blob([new Uint8Array(rendered)]).stream())
          .transform({ width, height, fit: 'squeeze' })
          .output({ format: 'image/jpeg', quality: 90, anim: false });
        rendered = await readBytes(output.response(), maxSourceBytes);
      }
      return rendered;
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(422, '封面图片无法解码或排版，请检查原图后重试');
    }
  });
  const stored = await env.MEDIA.put(key, jpeg, {
    httpMetadata: { contentType: 'image/jpeg', cacheControl: 'public, max-age=31536000, immutable' },
    onlyIf: { etagDoesNotMatch: '*' },
  });
  const object = stored ?? (await env.MEDIA.head(key));
  if (!object) throw new HttpError(503, '封面缓存暂时无法保存，请稍后重试');
  return { object, source: 'rendered' };
}

export async function artRecords(
  db: D1Database,
  filter?: { resource: 'episodes' | 'productions'; id?: string; category?: string; publishedOnly?: boolean },
) {
  const records: ArtRecord[] = [];
  if (!filter || filter.resource === 'episodes') {
    const conditions: string[] = [];
    const params: unknown[] = [];
    if (filter?.id) {
      conditions.push('e.id = ?');
      params.push(filter.id);
    } else if (filter?.category) {
      conditions.push('e.category = ?');
      params.push(filter.category);
    }
    if (filter?.publishedOnly) {
      conditions.push("e.status = 'published' AND e.published_at <= ?");
      params.push(new Date().toISOString());
    }
    const where = conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '';
    const query = db.prepare(
      `SELECT e.id, e.title, e.episode_number AS episodeNumber, e.cover_url AS coverUrl, c.name AS categoryName FROM episodes e JOIN categories c ON c.id = e.category${where}`,
    );
    const rows = await (params.length ? query.bind(...params) : query).all<Omit<ArtRecord, 'resource'>>();
    if (!rows.success) throw new HttpError(503, '节目图片引用暂时无法读取');
    records.push(...rows.results.map((row) => ({ ...row, resource: 'episodes' as const })));
  }
  if (!filter || filter.resource === 'productions') {
    const query = db.prepare(
      `SELECT p.data, c.name AS categoryName FROM productions p JOIN categories c ON c.id = json_extract(p.data, '$.category')${filter?.id ? ' WHERE p.id = ?' : filter?.category ? " WHERE json_extract(p.data, '$.category') = ?" : ''}`,
    );
    const rows = await (
      filter?.id ? query.bind(filter.id) : filter?.category ? query.bind(filter.category) : query
    ).all<{ data: string; categoryName: string }>();
    if (!rows.success) throw new HttpError(503, '制作图片引用暂时无法读取');
    for (const row of rows.results) {
      const production = JSON.parse(row.data) as Production;
      if (production.assets.cover)
        records.push({
          id: production.id,
          title: production.title,
          episodeNumber: production.episodeNumber,
          coverUrl: production.assets.cover.url,
          categoryName: row.categoryName,
          resource: 'productions',
        });
    }
  }
  return records;
}

export async function currentArtPrefixes(db: D1Database) {
  const [records, { theme }] = await Promise.all([artRecords(db), getAppearance(db)]);
  const locations = await Promise.all(
    records.flatMap((record) => [artLocation(record, theme), artLocation(record, null)]),
  );
  return [...new Set(locations.map(({ prefix }) => prefix))];
}
