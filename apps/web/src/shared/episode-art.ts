import type { ThemeId } from './appearance';
import { coverArtwork, coverDesignSize, coverLayouts } from './cover-composition';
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

export type EpisodeCoverLayout = 'grid' | 'catalogue' | 'related' | 'detail';

export function episodeThumbnailSizes(theme: ThemeId, layout: EpisodeCoverLayout = 'grid'): string {
  const scale = coverArtwork(theme).width / coverDesignSize;
  if (layout === 'detail') {
    return [
      `(max-width: 760px) ${100 * scale}vw`,
      `(max-height: 820px) ${360 * scale}px`,
      `(max-width: 1080px) ${320 * scale}px`,
      `${430 * scale}px`,
    ].join(', ');
  }
  if (theme === 'stillwood') {
    const mobile =
      layout === 'grid'
        ? '(max-width: 520px) calc(100vw - 48px), (max-width: 760px) calc((100vw - 72px) / 2)'
        : '(max-width: 760px) clamp(88px, 24vw, 130px)';
    return [
      mobile,
      '(max-width: 1240px) calc((89.44vw - 48px) / 3)',
      layout === 'related'
        ? 'calc((min(89.44vw, 1424px) - 64px) / 3)'
        : 'calc((min(89.44vw, 1424px) - 84px) / 4)',
    ].join(', ');
  }
  if (theme === 'human-sample' && layout === 'catalogue') {
    return [
      `(max-width: 480px) ${120 * scale}px`,
      `(max-width: 760px) ${160 * scale}px`,
      `${260 * scale}px`,
    ].join(', ');
  }
  const mobile =
    layout === 'related'
      ? [`(max-width: 760px) ${76 * scale}px`]
      : [
          `(max-width: 480px) calc((100vw - 48px) * ${scale})`,
          `(max-width: 760px) calc((100vw - 68px) * ${scale} / 2)`,
        ];
  return [
    ...mobile,
    `(max-width: 1100px) calc((90.8vw - 48px) * ${scale} / 3)`,
    `calc((min(90.8vw, 1424px) - 64px) * ${scale} / 3)`,
  ].join(', ');
}
