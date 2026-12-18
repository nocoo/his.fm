import { FramedCover } from '../components/FramedCover';
import type { PublicEpisodeSummary } from '../shared/episode';
import { type EpisodeCoverLayout, episodeThumbnailProps, episodeThumbnailSizes } from '../shared/episode-art';
import { useAppearance } from './Appearance';

export function EpisodeCover({
  episode,
  categoryName,
  layout = 'grid',
  priority = false,
}: {
  episode: PublicEpisodeSummary;
  categoryName: string;
  layout?: EpisodeCoverLayout;
  priority?: boolean;
}) {
  const { id } = useAppearance();
  return (
    <FramedCover
      className="episode-cover"
      imageClassName="episode-cover-image"
      {...episodeThumbnailProps(episode, id)}
      sizes={episodeThumbnailSizes(id, layout)}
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
