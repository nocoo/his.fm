import type { ThemeId } from './appearance';
import { coverLayouts } from './cover-composition';
import type { PublicEpisode } from './episode';

export type ArtRecord = {
  id: string;
  title: string;
  episodeNumber: number;
  coverUrl: string;
  categoryName: string;
  resource: 'episodes' | 'productions';
};

export async function withShareArtwork(episode: PublicEpisode, origin: string) {
  const url = `${origin}/episodes/${encodeURIComponent(episode.id)}/share.jpg`;
  if (episode.pageSeo.ogImageUrl !== url) return episode;
  const version = await artVersion({ ...episode, categoryName: '' }, null);
  return { ...episode, pageSeo: { ...episode.pageSeo, ogImageUrl: `${url}?v=${version}` } };
}

export async function artVersion(
  record: Pick<ArtRecord, 'coverUrl' | 'title' | 'episodeNumber' | 'categoryName'>,
  theme: ThemeId | null,
) {
  const inputs = theme
    ? [
        record.coverUrl,
        theme,
        record.title,
        record.episodeNumber,
        record.categoryName,
        coverLayouts[theme].frameDigest,
      ]
    : [record.coverUrl];
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(JSON.stringify(['jpeg-v1', ...inputs])),
  );
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function artLocation(record: ArtRecord, theme: ThemeId | null, size = 1400) {
  const version = await artVersion(record, theme);
  const kind = theme ? 'art' : 'share';
  const prefix = theme ? `rendered/art/${theme}/${version}/` : `rendered/share/${version}/`;
  const query = new URLSearchParams({ v: version });
  if (theme && size !== 1400) query.set('size', String(size));
  return {
    prefix,
    key: `${prefix}${theme ? size : 1200}.jpg`,
    version,
    url: `/episodes/${encodeURIComponent(record.id)}/${kind}.jpg?${query}`,
  };
}

export const episodeThumbnailWidths = [160, 240, 320, 480, 640, 960] as const;

export function episodeThumbnailKey(
  source: string,
  origin = 'https://his.fm',
  mediaBase = 'https://f.no.mt',
): string | null {
  try {
    const url = new URL(source, origin);
    const base = new URL(`${mediaBase.replace(/\/$/, '')}/`, origin);
    if (url.username || url.password || url.search || url.hash) return null;
    const path =
      url.origin === origin && url.pathname.startsWith('/media/')
        ? url.pathname.slice(7)
        : url.origin === base.origin && url.pathname.startsWith(base.pathname)
          ? url.pathname.slice(base.pathname.length)
          : '';
    const key = decodeURIComponent(path);
    return key &&
      !/[\\\p{Cc}]/u.test(key) &&
      !key.split('/').some((part) => !part || part === '.' || part === '..')
      ? key
      : null;
  } catch {
    return null;
  }
}

export function episodeThumbnailProps(
  episode: Pick<PublicEpisode, 'id' | 'version' | 'coverUrl'>,
  theme: ThemeId,
) {
  if (
    !episodeThumbnailKey(episode.coverUrl) ||
    /^https:\/\/f\.no\.mt\/images\/episode-0[1-3]\.webp$/.test(episode.coverUrl)
  )
    return { src: episode.coverUrl };
  const path = `/media/episode-thumbnails/${encodeURIComponent(episode.id)}/${episode.version}/${theme}`;
  return {
    src: `${path}/320.webp`,
    srcSet: episodeThumbnailWidths.map((w) => `${path}/${w}.webp ${w}w`).join(', '),
  };
}

const slot = (expr: string, cap: number, scale: number) => `calc(min(${expr}, ${cap}px) * ${scale})`;

export function episodeThumbnailSizes(scale: number, detail = false, list = false): string {
  const entries: Array<[string, string, number]> = detail
    ? [
        ['(max-width: 538px) ', '(100vw - 48px)', 274],
        ['(max-width: 760px) ', '490px', 490],
        ['', 'min(90.8vw, 1424px) * 0.4185', 640],
      ]
    : list
      ? [
          ['(max-width: 760px) ', '160px', 160],
          ['', '260px', 260],
        ]
      : [
          ['(max-width: 480px) ', '(100vw - 48px)', 240],
          ['(max-width: 760px) ', '((100vw - 68px) / 2)', 170],
          ['(max-width: 1100px) ', '((90.8vw - 48px) / 3)', 200],
          ['', '((min(90.8vw, 1424px) - 64px) / 3)', 240],
        ];
  return entries.map(([media, expr, cap]) => `${media}${slot(expr, cap, scale)}`).join(', ');
}
