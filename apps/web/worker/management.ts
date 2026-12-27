import { type Actor, editorialPriority } from '../src/shared/production';
import { routeAgentTokens } from './agent-tokens';
import { getAppearance, routeAppearance } from './appearance';
import { routeBumpers } from './bumpers';
import { getCategory, routeCategories } from './categories';
import { routeCover } from './cover';
import { pregenerateEpisodeArt } from './episode-art-pregenerate';
import { getEpisode, listAllEpisodes, mutateEpisode } from './episodes';
import { HttpError, json, requireScope } from './http';
import { routeProductions } from './production';
import { routePromptSlots } from './prompt-slots';
import { routeCachePurge } from './public-cache';
import { routeSiteSeo } from './seo-store';
import { routeStorage } from './storage';

export async function routeChannel(request: Request, _env: Env, actor: Actor): Promise<Response> {
  if (request.method === 'GET') {
    requireScope(actor, 'prompts:read');
    return json({ priority: editorialPriority });
  }
  requireScope(actor, 'prompts:write');
  throw new HttpError(405, '旧提示词字段已只读，请使用 /channel/prompt-slots');
}

export async function routeManagement(
  request: Request,
  env: Env,
  path: string,
  actor: Actor,
  ctx?: ExecutionContext,
): Promise<Response | null> {
  let response: Response | null;
  let pregenTarget: string | null = null;
  const category = /^\/categories(?:\/([a-z0-9-]+))?$/.exec(path);
  const bumper = /^\/bumpers(?:\/([^/]+))?$/.exec(path);
  const episode = /^\/episodes(?:\/([^/]+))?$/.exec(path);
  const cover = /^\/(productions|episodes)\/([^/]+)\/cover\.png$/.exec(path);
  const promptSlots = /^\/(?:channel|categories\/([a-z0-9-]+))\/prompt-slots(\/.*)?$/.exec(path);
  const publication = /^\/productions\/([^/]+)\/publications(?:\/(?:site|wechat|xiaoyuzhou))?$/.exec(path);

  if (path === '/cache/purge') {
    return routeCachePurge(request, env, actor, ctx);
  }
  if (promptSlots) {
    response = await routePromptSlots(request, env, actor, promptSlots[1], promptSlots[2]);
  } else if (cover) {
    response = await routeCover(request, env, actor, cover[1] as 'productions' | 'episodes', cover[2]);
  } else if (category) {
    const prevName =
      category[1] && request.method === 'PUT'
        ? await getCategory(env.DB, category[1])
            .then((c) => c.name)
            .catch(() => null)
        : null;
    response = await routeCategories(request, env, actor, category[1]);
    if (response.ok && category[1] && request.method === 'PUT') {
      const updated = ((await response.clone().json()) as { category?: { id: string; name: string } })
        .category;
      if (updated && updated.name !== prevName) pregenTarget = `/categories/${updated.id}`;
    }
  } else if (path === '/channel') {
    response = await routeChannel(request, env, actor);
  } else if (path === '/seo') {
    response = await routeSiteSeo(request, env, actor);
  } else if (path === '/appearance') {
    const prevTheme =
      request.method === 'PUT'
        ? await getAppearance(env.DB)
            .then((a) => a.theme)
            .catch(() => null)
        : null;
    response = await routeAppearance(request, env, actor);
    if (response.ok && request.method === 'PUT') {
      const updated = ((await response.clone().json()) as { appearance?: { theme: string } }).appearance;
      if (updated && updated.theme !== prevTheme) pregenTarget = '/appearance';
    }
  } else if (bumper) {
    response = await routeBumpers(request, env, actor, bumper[1]);
  } else if (path === '/storage' || path.startsWith('/storage/')) {
    const url = new URL(request.url);
    url.pathname = `/admin/api${path}`;
    response = await routeStorage(new Request(url, request), env, actor);
  } else if (path === '/agent-tokens' || path.startsWith('/agent-tokens/')) {
    response = await routeAgentTokens(request, env, path, actor);
  } else if (episode) {
    requireScope(
      actor,
      request.method === 'GET'
        ? 'episodes:read'
        : request.method === 'DELETE'
          ? 'episodes:delete'
          : 'episodes:write',
    );
    if (request.method === 'GET') {
      response = episode[1]
        ? json({ episode: await getEpisode(env.DB, episode[1], false, actor) })
        : json({ episodes: await listAllEpisodes(env.DB, actor) });
    } else if (
      (episode[1] && ['PUT', 'PATCH', 'DELETE'].includes(request.method)) ||
      (!episode[1] && request.method === 'POST')
    ) {
      response = await mutateEpisode(request, env.DB, actor, episode[1], {
        bucket: env.MEDIA,
        origin: new URL(request.url).origin,
        mediaBase: env.MEDIA_BASE_URL ?? 'https://f.no.mt',
        onArtAffectingMutation: (episodeId) => {
          pregenTarget = `/episodes/${episodeId}`;
        },
      });
    } else {
      throw new HttpError(405, 'Unsupported episode method');
    }
  } else {
    response = await routeProductions(request, env, path, actor);
    if (response?.ok && publication && (request.method === 'POST' || request.method === 'PATCH')) {
      pregenTarget = path;
    }
  }

  if (response?.ok && pregenTarget) {
    const generation = pregenerateEpisodeArt(env, new URL(request.url).origin, pregenTarget);
    if (ctx) ctx.waitUntil(generation);
    else await generation;
  }
  return response;
}
