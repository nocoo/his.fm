import { compareColumnEpisodes, projectPublicEpisodeSummary } from '../src/shared/episode';
import { episodeCanonicalUrl, episodePublicPath } from '../src/shared/episode-url';
import { programmeColumnDescriptionForEpisodes } from '../src/shared/public-copy';
import { categoriesWithIndexableEpisodes, filterIndexableEpisodes } from '../src/shared/public-index';
import { resolveAboutPageSeo, resolveCatalogueSeo, resolveSiteDefaults } from '../src/shared/seo-resolve';
import { listCategories } from './categories';
import { readPublishedEpisodes } from './episodes';
import { getSiteSeo } from './seo-store';

async function loadPublicCatalogue(db: D1Database, origin: string) {
  const [siteRecord, categories, records] = await Promise.all([
    getSiteSeo(db),
    listCategories(db),
    readPublishedEpisodes(db),
  ]);
  const { version: _v, updatedAt: siteUpdatedAt, updatedBy: _b, ...site } = siteRecord;
  const indexable = filterIndexableEpisodes(records, origin, site);
  const episodes = indexable.map(projectPublicEpisodeSummary);
  const activeCategories = categoriesWithIndexableEpisodes(categories, episodes);
  const description = programmeColumnDescriptionForEpisodes(categories, episodes);
  return { site, siteUpdatedAt, categories, indexable, episodes, activeCategories, description };
}

export async function buildLlmsFull(db: D1Database, origin: string) {
  const { site, episodes, activeCategories, description } = await loadPublicCatalogue(db, origin);
  const sections = activeCategories
    .map((category) => {
      const items = episodes.filter((ep) => ep.category === category.id).sort(compareColumnEpisodes);
      return items.length
        ? `## ${category.name}\n\n${items.map((ep) => `- [${ep.title}](${episodeCanonicalUrl(origin, ep)}): ${ep.summary}`).join('\n')}`
        : '';
    })
    .filter(Boolean)
    .join('\n\n');
  return `# ${site.siteName}

> ${description}

## Public catalogue

- [Home](${origin}/)
- [All episodes](${origin}/episodes)
- [About](${origin}/about)
- [RSS](${origin}/feed.xml)
- [Sitemap](${origin}/sitemap.xml)
- [Agent API](${origin}/api/agent)

Public pages and \`/api/episodes\` never include full transcripts. Authenticated admin and agent APIs retain transcripts.

## Episodes by category

${sections || '_No published episodes yet._'}
`;
}

export async function buildLlmsTxt(db: D1Database, origin: string) {
  const { activeCategories, description } = await loadPublicCatalogue(db, origin);
  const columnList = activeCategories.map((c) => c.name).join('、') || '多个栏目';
  return `# his.fm

> ${description}

his.fm 是主理人李征的中文播客，设有 ${columnList} 等栏目。公开网站提供节目摘要、参考资料与 RSS；完整逐字稿仅保存在管理后台。

## Sister sites

- [lizheng.blog](https://lizheng.blog)
- [lizheng.dev](https://lizheng.dev)
- [lizheng.me](https://lizheng.me)
- [hexly.ai](https://hexly.ai)
- [basaltui.com](https://basaltui.com)

## Public discovery

- [Home](${origin}/)
- [All episodes](${origin}/episodes)
- [About](${origin}/about)
- [RSS](${origin}/feed.xml)
- [Expanded catalogue](${origin}/llms-full.txt)
- [Sitemap](${origin}/sitemap.xml)

## Editorial priority

Global prompt > selected category prompt > episode intent > source material. Authenticated agents must read current guidance before every creative task. Read ${origin}/api/agent/channel/prompt-slots and ${origin}/api/agent/categories/:id/prompt-slots with prompts:read; use ?slot=editor,collector for merged enabled roles. Prompt-slot writes require prompts:write and the current collection version.

## Agent API

- [Service discovery](${origin}/api/agent): Scoped external REST content management.
- [OpenAPI 3.1](${origin}/api/agent/openapi.json): Complete machine-readable contract.
- [API onboarding](${origin}/api/agent/instructions): Authentication, scopes, versioned content operations.

Discovery is public; all production data requires a studio-issued bearer token. Public pages and /api/episodes never include episode transcripts; authenticated agent and admin APIs retain them. This service does not expose MCP or A2A.
`;
}

const xmlMap: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&apos;',
};
const escapeXml = (value: string) => value.replace(/[&<>"']/g, (ch) => xmlMap[ch]);
const urlEntry = (loc: string, lastmod?: string) =>
  `  <url>\n    <loc>${escapeXml(loc)}</loc>${lastmod ? `\n    <lastmod>${escapeXml(lastmod.slice(0, 10))}</lastmod>` : ''}\n  </url>`;
// biome-ignore lint/complexity/useMathMinMax: ISO timestamps compare lexicographically.
const latestTimestamp = (values: string[]) => values.reduce((a, b) => (b > a ? b : a), '');

export async function buildSitemap(db: D1Database, origin: string) {
  const { site, siteUpdatedAt, categories, indexable } = await loadPublicCatalogue(db, origin);
  const homeLastmod = latestTimestamp([siteUpdatedAt, latestTimestamp(indexable.map((ep) => ep.updatedAt))]);
  const pages = [
    { seo: resolveSiteDefaults(site, origin), lastmod: homeLastmod },
    { seo: resolveCatalogueSeo(site, origin, indexable.length), lastmod: homeLastmod },
    { seo: resolveAboutPageSeo(site, origin), lastmod: homeLastmod },
    ...categories.flatMap((category) => {
      const items = indexable.filter((ep) => ep.category === category.id);
      return items.length
        ? [
            {
              seo: resolveCatalogueSeo(site, origin, items.length, category),
              lastmod: latestTimestamp(items.map((ep) => ep.updatedAt)) || homeLastmod,
            },
          ]
        : [];
    }),
  ];
  const entries = [
    ...pages.filter((p) => !p.seo.noindex).map((p) => urlEntry(p.seo.canonical, p.lastmod)),
    ...indexable.map((ep) => urlEntry(`${origin}${episodePublicPath(ep.category, ep.slug)}`, ep.updatedAt)),
  ].join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${entries}\n</urlset>`;
}

export function buildRobotsTxt(origin: string) {
  return `User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /login\nDisallow: /api/\n\nSitemap: ${origin}/sitemap.xml\n`;
}
