import { themeChromeColor, themeFaviconPngSrc, themeFaviconSrc, themes } from '../src/brand/themes';
import criticalCss from '../src/public/public-critical.generated.ts';
import { themeIdSchema } from '../src/shared/appearance';
import {
  episodePublicPath,
  type PublicEpisode,
  projectPublicEpisode,
  projectPublicEpisodeSummary,
} from '../src/shared/episode';
import { withShareArtwork } from '../src/shared/episode-art';
import {
  cataloguePageRedirectTarget,
  cataloguePaginationLinks,
  categoriesWithIndexableEpisodes,
  filterIndexableEpisodes,
  PUBLIC_HTML_CACHE_CONTROL,
  parseCataloguePage,
} from '../src/shared/public-runtime';
import {
  episodeBreadcrumbs,
  injectSeoIntoHtml,
  podcastEpisodeJsonLd,
  podcastSeriesJsonLd,
  resolveAboutPageSeo,
  resolveCatalogueSeo,
  resolveSiteDefaults,
} from '../src/shared/seo';
import { getAppearance } from './appearance';
import { listCategories } from './categories';
import {
  findPublishedEpisodeBySlug,
  readPublishedEpisodeDetail,
  readPublishedEpisodeSummaries,
  resolveCategoryAlias,
} from './episodes';
import { HttpError, redirect } from './http';
import { renderHeroPreloads, renderPublicPage } from './public-render';
import { getSiteSeo } from './seo-store';

const TRAKS_BODY_SNIPPET = `<script nonce="__HISFM_CSP_NONCE__">window.traks=window.traks||function(){(window.traks.q=window.traks.q||[]).push(arguments)}</script>
<script defer nonce="__HISFM_CSP_NONCE__" data-site="pb_live_n79lt8f1ry7jcqhl4r74xmt9" src="https://track-collect.nocoo.cloud/t.js"></script>`;

/** Inline above-the-fold rules before the render-blocking full bundle. */
export function preparePublicShellHead(html: string): string {
  const style = `<style id="public-critical">${criticalCss.replace(/<\//g, '<\\/')}</style>`;
  const firstStylesheet = html.search(/<link rel="stylesheet"/i);
  if (firstStylesheet >= 0) return `${html.slice(0, firstStylesheet)}${style}${html.slice(firstStylesheet)}`;
  return html.includes('</head>') ? html.replace('</head>', `${style}</head>`) : `${style}${html}`;
}

export const publicCriticalCssForTests = () => criticalCss;

async function loadShell(request: Request, env: Env) {
  const asset = await env.ASSETS.fetch(new Request(new URL('/', request.url)));
  if (!asset.ok) throw new HttpError(503, '页面暂时无法加载，请稍后重试。');
  return asset.text();
}

export async function maybeServePublicHtml(request: Request, env: Env): Promise<Response | null> {
  if (request.method !== 'GET' && request.method !== 'HEAD') return null;
  const url = new URL(request.url);
  const { pathname: path, origin } = url;
  const mediaBase = env.MEDIA_BASE_URL ?? 'https://f.no.mt';
  let status = 200;

  const legacyEpisode = /^\/episodes\/([^/]+)$/.exec(path);
  if (legacyEpisode) {
    const hit = await findPublishedEpisodeBySlug(env.DB, legacyEpisode[1]);
    if (hit) return redirect(`${origin}${episodePublicPath(hit.category, hit.slug)}`);
    status = 404;
  }

  const categoryEpisode = /^\/episodes\/([^/]+)\/([^/]+)$/.exec(path);
  const rawCatalogueCategory = path === '/episodes' ? url.searchParams.get('category') : null;
  const aliasTarget =
    categoryEpisode?.[1] ??
    (rawCatalogueCategory && rawCatalogueCategory !== 'all' ? rawCatalogueCategory : null);
  const needsHtml =
    path === '/' || path === '/about' || path === '/episodes' || Boolean(categoryEpisode || legacyEpisode);
  if (!needsHtml) {
    if (path.includes('.')) return null;
    status = 404;
  }

  let siteRecord: Awaited<ReturnType<typeof getSiteSeo>>;
  let appearance: Awaited<ReturnType<typeof getAppearance>>;
  let records: Awaited<ReturnType<typeof readPublishedEpisodeSummaries>>;
  let categories: Awaited<ReturnType<typeof listCategories>>;
  let shell: string;
  let resolvedAlias: string | null;
  const htmlStartedAt = performance.now();
  let loadMs: number;
  try {
    const loadStartedAt = performance.now();
    [siteRecord, appearance, records, categories, shell, resolvedAlias] = await Promise.all([
      getSiteSeo(env.DB),
      getAppearance(env.DB),
      readPublishedEpisodeSummaries(env.DB),
      listCategories(env.DB),
      loadShell(request, env),
      aliasTarget ? resolveCategoryAlias(env.DB, aliasTarget) : Promise.resolve(null),
    ]);
    loadMs = performance.now() - loadStartedAt;
  } catch (error) {
    console.error(
      JSON.stringify({
        event: 'public_html_load_failed',
        path,
        message: error instanceof Error ? error.message : 'Unknown error',
      }),
    );
    throw new HttpError(503, '页面暂时无法加载，请稍后重试。');
  }

  const { version: _v, updatedAt: _a, updatedBy: _b, ...site } = siteRecord;
  const indexableRecords = filterIndexableEpisodes(records, origin, site);
  const names = new Map(categories.map((c) => [c.id, c.name]));
  const summaries = indexableRecords.map(projectPublicEpisodeSummary);
  const activeCategories = categoriesWithIndexableEpisodes(categories, summaries);
  let seo = resolveSiteDefaults(site, origin);
  let jsonLd: unknown[] = [podcastSeriesJsonLd(origin, site, activeCategories)];
  let episode: PublicEpisode | undefined;
  let extraHead = '';

  if (path === '/about') {
    seo = resolveAboutPageSeo(site, origin);
  } else if (path === '/episodes') {
    let categoryQuery = rawCatalogueCategory;
    if (rawCatalogueCategory && rawCatalogueCategory !== 'all') {
      if (resolvedAlias && resolvedAlias !== rawCatalogueCategory) {
        const next = new URL(url);
        next.searchParams.set('category', resolvedAlias);
        return redirect(`${next.pathname}${next.search}`);
      }
      categoryQuery = resolvedAlias ?? rawCatalogueCategory;
    }
    const category =
      categoryQuery && categoryQuery !== 'all' ? categories.find((c) => c.id === categoryQuery) : undefined;
    if (categoryQuery && categoryQuery !== 'all' && !category) status = 404;
    const rawPage = url.searchParams.get('page');
    const categoryEpisodes =
      categoryQuery && categoryQuery !== 'all'
        ? summaries.filter((item) => item.category === categoryQuery)
        : summaries;
    if (category && !categoryEpisodes.length) status = 404;
    if (status !== 404) {
      const previewTheme = themeIdSchema.safeParse(url.searchParams.get('theme'));
      const redirectTarget = cataloguePageRedirectTarget(
        category?.id ?? null,
        rawPage,
        categoryEpisodes.length,
        previewTheme.success ? previewTheme.data : null,
      );
      if (redirectTarget) return redirect(`${origin}${redirectTarget}`);
    }
    const page = parseCataloguePage(rawPage);
    seo = resolveCatalogueSeo(site, origin, categoryEpisodes.length, category, category?.seo, page);
    extraHead = cataloguePaginationLinks(origin, category?.id ?? null, page, categoryEpisodes.length).join(
      '\n',
    );
  } else if (categoryEpisode) {
    const [, categoryId, slug] = categoryEpisode;
    const resolvedCategory = resolvedAlias ?? categoryId;
    if (resolvedAlias && resolvedAlias !== categoryId)
      return redirect(`${origin}${episodePublicPath(resolvedAlias, slug)}`);
    const summaryRecord = indexableRecords.find(
      (item) => item.category === resolvedCategory && item.slug === slug,
    );
    const record = summaryRecord ? await readPublishedEpisodeDetail(env.DB, summaryRecord.id) : null;
    if (!record) status = 404;
    else {
      episode = await withShareArtwork(
        projectPublicEpisode(record, origin, {
          site,
          categoryName: names.get(record.category) ?? record.category,
        }),
        origin,
      );
      const category = categories.find((c) => c.id === record.category);
      seo = episode.pageSeo;
      if (category) {
        const audioUrl = episode.audioUrl
          ? /^https?:\/\//i.test(episode.audioUrl)
            ? episode.audioUrl
            : `${mediaBase}${episode.audioUrl.replace(/^\/media/, '')}`
          : null;
        jsonLd = [
          podcastSeriesJsonLd(origin, site, activeCategories),
          podcastEpisodeJsonLd(origin, episode, site, audioUrl),
          episodeBreadcrumbs(origin, category, episode),
        ];
      }
    }
  }

  if (status === 404) {
    seo = { ...seo, title: '页面不存在 · his.fm', canonical: '', noindex: true };
    jsonLd = [];
    extraHead = '';
  }

  const data = {
    origin,
    site,
    appearance: { theme: appearance.theme },
    episodes: summaries,
    episode,
    categories: activeCategories,
  };
  const preview = themeIdSchema.safeParse(url.searchParams.get('theme'));
  const theme = preview.success ? preview.data : appearance.theme;
  const chrome = themeChromeColor(theme, path, preview.success);
  const renderStartedAt = performance.now();
  const rendered = renderPublicPage(`${path}${url.search}`, data);
  const renderMs = performance.now() - renderStartedAt;
  const bootstrap = JSON.stringify(data)
    .replace(/</g, '\\u003c')
    .replaceAll('__HISFM_CSP_NONCE__', '\\u005f_HISFM_CSP_NONCE__');
  let html = preparePublicShellHead(injectSeoIntoHtml(shell, seo, jsonLd, origin, extraHead))
    .replace(
      '<div id="root"></div>',
      () =>
        `<div id="root">${rendered}</div><script id="public-data" type="application/json" nonce="__HISFM_CSP_NONCE__">${bootstrap}</script>`,
    )
    .replace(
      '<html',
      `<html data-public-theme="${theme}" style="--public-paper:${themes[theme].palette[0]};--public-chrome:${chrome}"`,
    )
    .replace(/<meta name="(?:color-scheme|theme-color)"[^>]*>\s*/g, '')
    .replace(/<link rel="icon"[^>]*>\s*/g, '')
    .replace(
      '</head>',
      `<meta name="color-scheme" content="light" /><meta name="theme-color" content="${chrome}" /><link rel="icon" type="image/svg+xml" href="${themeFaviconSrc(theme)}" /><link rel="icon" type="image/png" sizes="32x32" href="${themeFaviconPngSrc(theme)}" />${path === '/' ? renderHeroPreloads(theme) : ''}</head>`,
    );
  if (html.includes('</body>')) html = html.replace('</body>', `${TRAKS_BODY_SNIPPET}</body>`);
  const headers: Record<string, string> = {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': status === 200 ? PUBLIC_HTML_CACHE_CONTROL : 'no-store',
  };
  if (env.ENVIRONMENT !== 'production') {
    const totalMs = performance.now() - htmlStartedAt;
    headers['Server-Timing'] =
      `load;dur=${loadMs.toFixed(1)}, render;dur=${renderMs.toFixed(1)}, total;dur=${totalMs.toFixed(1)}`;
  }
  const response = new Response(html, { status, headers });
  return request.method === 'HEAD' ? new Response(null, response) : response;
}
