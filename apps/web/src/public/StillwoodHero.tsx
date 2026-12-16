import { ArrowDown, ArrowUpRight } from '@nocoo/basalt/icons';
import { themes } from '../brand/themes';
import { AudioSeek } from '../components/AudioPlayer';
import { formatAudioTime } from '../components/AudioPlayer.model';
import type { AudioControls } from '../components/useAudio';
import { episodePublicPath, formatEpisodeLabel, type PublicEpisodeSummary } from '../shared/episode';
import { PublicLink } from './Appearance';
import { PlayButton, PlaybackStatus, useEpisodeTrack, usePlayback } from './Playback';
import { heroImageSizes, ThemeImage } from './ThemeImage';

const theme = themes.stillwood;

export function StillwoodHero({
  featured,
  categoryName,
}: {
  featured?: PublicEpisodeSummary;
  categoryName: string;
}) {
  const { current, controlsFor, started } = usePlayback();
  const track = useEpisodeTrack(featured, categoryName);
  const controls = track && controlsFor(track);
  return (
    <section
      className="stillwood-hero"
      data-playing={(current && controlsFor(current).playing) || undefined}
      data-with-mini={(started && !controls?.selected) || undefined}
    >
      <figure className="stillwood-forest">
        <ThemeImage priority {...heroImageSizes('stillwood')} />
      </figure>
      <div className="stillwood-copy">
        <h1>
          {theme.heading.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </h1>
        <p>{theme.introduction}</p>
        <PublicLink to="/episodes" className="text-link">
          找一期，歇一会儿 <ArrowUpRight aria-hidden="true" />
        </PublicLink>
      </div>
      {featured ? (
        <Broadcast
          episode={featured}
          label={formatEpisodeLabel(categoryName, featured.episodeNumber)}
          controls={controls}
        />
      ) : (
        <a className="stillwood-fallback" href="#episodes">
          查看节目 <ArrowDown size={18} aria-hidden="true" />
        </a>
      )}
    </section>
  );
}

function Broadcast({
  episode,
  label,
  controls,
}: {
  episode: PublicEpisodeSummary;
  label: string;
  controls: AudioControls | null;
}) {
  const { registerButton } = usePlayback();
  const path = episodePublicPath(episode.category, episode.slug);
  if (!controls) {
    return (
      <PublicLink className="stillwood-broadcast summary-only" to={path}>
        <span className="broadcast-name">
          <strong>{episode.title}</strong>
          <span className="broadcast-meta">{label}</span>
        </span>
        <span className="broadcast-more">
          先读摘要 <ArrowUpRight aria-hidden="true" />
        </span>
      </PublicLink>
    );
  }
  return (
    <section className="stillwood-broadcast" aria-label="本期节目">
      <PlayButton
        controls={controls}
        title={episode.title}
        playRef={controls.selected ? registerButton : undefined}
      />
      <div className="broadcast-name">
        <PublicLink to={path}>
          <strong>{episode.title}</strong>
        </PublicLink>
        <div className="broadcast-meta">
          <span>{label}</span>
          <PlaybackStatus controls={controls} />
        </div>
      </div>
      <div className="broadcast-time">
        <span>{formatAudioTime(controls.position)}</span>
        <AudioSeek controls={controls} />
        <span>{controls.duration ? formatAudioTime(controls.duration) : '—:——'}</span>
      </div>
      <PublicLink className="broadcast-more" to={path} aria-label="本期内容">
        <span>本期内容</span> <ArrowUpRight aria-hidden="true" />
      </PublicLink>
    </section>
  );
}
