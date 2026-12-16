import { FramedCover } from '../components/FramedCover';
import { coverArtwork, coverDesignSize } from '../shared/cover-composition';
import type { PublicEpisodeSummary } from '../shared/episode';
import { episodeThumbnailProps, episodeThumbnailSizes } from '../shared/episode-art';
import { useAppearance } from './Appearance';

export function EpisodeCover({
  episode,
  categoryName,
  layout = 'grid',
  priority = false,
}: {
  episode: PublicEpisodeSummary;
  categoryName: string;
  layout?: 'grid' | 'catalogue' | 'related' | 'picks' | 'detail';
  priority?: boolean;
}) {
  const { id } = useAppearance();
  const scale = coverArtwork(id).width / coverDesignSize;
  const catalogueLayout = id === 'human-sample' ? 'list' : 'grid';
  return (
    <FramedCover
      className="episode-cover"
      imageClassName="episode-cover-image"
      {...episodeThumbnailProps(episode, id)}
      sizes={episodeThumbnailSizes(scale, layout === 'catalogue' ? catalogueLayout : layout)}
      title={episode.title}
      episodeNumber={episode.episodeNumber}
      categoryName={categoryName}
      alt={`${episode.title}的节目封面`}
      width={1600}
      height={1600}
      loading={priority ? undefined : 'lazy'}
      fetchPriority={priority ? 'high' : undefined}
      decoding={priority ? 'sync' : 'async'}
    />
  );
}
