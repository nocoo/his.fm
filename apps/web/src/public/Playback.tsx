import { Pause, Play, RotateCcw } from '@nocoo/basalt/icons';
import { createContext, type ReactNode, type Ref, useContext, useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { AudioPlayerView, audioStatus } from '../components/AudioPlayer';
import { formatAudioTime } from '../components/AudioPlayer.model';
import { type AudioControls, useAudio } from '../components/useAudio';
import { coverArtwork, coverDesignSize } from '../shared/cover-composition';
import { episodePublicPath, type PublicEpisodeSummary } from '../shared/episode';
import { episodeThumbnailProps, episodeThumbnailSizes } from '../shared/episode-art';
import { PublicLink, useAppearance } from './Appearance';
import { usePublicOrigin } from './PublicData';

const PlaybackContext = createContext<
  (ReturnType<typeof useAudio> & { registerButton: (button: HTMLButtonElement | null) => void }) | null
>(null);

export function usePlayback() {
  const player = useContext(PlaybackContext);
  if (!player) throw new Error('Playback provider is missing');
  return player;
}

export function Playback({ children }: { children: ReactNode }) {
  const player = useAudio();
  const [button, registerButton] = useState<HTMLButtonElement | null>(null);
  return (
    <PlaybackContext.Provider value={{ ...player, registerButton }}>
      {player.audio}
      {children}
      {player.started && <MiniPlayer button={button} />}
    </PlaybackContext.Provider>
  );
}

export function useEpisodeTrack(episode?: PublicEpisodeSummary, categoryName?: string) {
  const origin = usePublicOrigin();
  return useMemo(() => {
    if (!episode?.audioUrl) return null;
    return {
      src: episode.audioUrl,
      title: episode.title,
      categoryName,
      href: episodePublicPath(episode.category, episode.slug),
      mediaArtworkUrl: `${origin}/episodes/${encodeURIComponent(episode.id)}/art.jpg`,
      durationSeconds: episode.durationSeconds,
    };
  }, [episode, categoryName, origin]);
}

export function EpisodePlayer({
  episode,
  categoryName,
}: {
  episode: PublicEpisodeSummary;
  categoryName?: string;
}) {
  const { id } = useAppearance();
  const { controlsFor, select, started, registerButton } = usePlayback();
  const track = useEpisodeTrack(episode, categoryName);
  useEffect(() => {
    if (track && !started) select(track);
  }, [track, select, started]);
  if (!track) return null;
  const controls = controlsFor(track);
  const cover = episodeThumbnailProps(episode, id);
  return (
    <AudioPlayerView
      {...track}
      controls={controls}
      playRef={controls.selected ? registerButton : undefined}
      coverUrl={cover.src}
      coverSrcSet={cover.srcSet}
      coverSizes={episodeThumbnailSizes(coverArtwork(id).width / coverDesignSize, 'detail')}
      episodeNumber={episode.episodeNumber}
    />
  );
}

export function PlayButton({
  controls,
  title,
  playRef,
}: {
  controls: AudioControls;
  title: string;
  playRef?: Ref<HTMLButtonElement>;
}) {
  const retry = controls.error || controls.playNotice;
  const replay = controls.phase === 'ended';
  const action = retry ? '重试' : replay ? '重播' : controls.requested ? '暂停' : '播放';
  return (
    <button
      ref={playRef}
      type="button"
      className="play-button"
      aria-label={`${action}《${title}》`}
      title={action}
      aria-busy={controls.loading}
      data-requested={controls.requested}
      onClick={controls.toggle}
    >
      {retry || replay ? (
        <RotateCcw aria-hidden="true" />
      ) : (
        <>
          <Play className="play-icon" aria-hidden="true" />
          <Pause className="pause-icon" aria-hidden="true" />
        </>
      )}
    </button>
  );
}

export function PlaybackStatus({ controls }: { controls: AudioControls }) {
  return (
    <span role="status">{controls.error || controls.playNotice ? '点击重试' : audioStatus(controls)}</span>
  );
}

function MiniPlayer({ button }: { button: HTMLButtonElement | null }) {
  const { pathname } = useLocation();
  const { current, controlsFor } = usePlayback();
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (!button) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(button);
    return () => observer.disconnect();
  }, [button]);
  if (!current?.href || (button && visible)) return null;
  const controls = controlsFor(current);
  return (
    <section className="mini-player" aria-label="随身播放器">
      <progress value={controls.position} max={controls.duration || 1} aria-label="节目进度" />
      <PlayButton controls={controls} title={current.title} />
      <PublicLink
        to={current.href}
        onClick={(event) => {
          if (!button || pathname !== current.href) return;
          event.preventDefault();
          button.scrollIntoView({ block: 'center' });
          button.focus({ preventScroll: true });
        }}
      >
        {current.title}
      </PublicLink>
      <PlaybackStatus controls={controls} />
      <span>{formatAudioTime(controls.position)}</span>
    </section>
  );
}
