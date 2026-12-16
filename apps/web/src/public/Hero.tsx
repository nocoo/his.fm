import { ArrowUpRight } from '@nocoo/basalt/icons';
import { BrandSymbol } from '../brand/Brand';
import { themes } from '../brand/themes';
import { episodePublicPath, formatEpisodeLabel, type PublicEpisodeSummary } from '../shared/episode';
import { PublicLink, useAppearance } from './Appearance';
import { durationLabel } from './model';
import { usePlayback } from './Playback';
import { StillwoodHero } from './StillwoodHero';
import { heroImageSizes, SPLIT_THEMES, ThemeImage } from './ThemeImage';

export function Hero({ featured, categoryName }: { featured?: PublicEpisodeSummary; categoryName: string }) {
  const { id } = useAppearance();
  if (id === 'stillwood') return <StillwoodHero featured={featured} categoryName={categoryName} />;

  const theme = themes[id];
  const layout = SPLIT_THEMES.has(id) ? 'split' : 'bleed';
  return (
    <section className="home-hero" data-hero-layout={layout}>
      <div className="hero-copy">
        <h1>
          {theme.heading.map((line) => (
            <span key={line}>{line}</span>
          ))}
        </h1>
        <p className="hero-introduction">{theme.introduction}</p>
        <PublicLink to="/episodes" className={id === 'grove' ? 'pill-button lime' : 'pill-button dark'}>
          找一期，歇一会儿 <ArrowUpRight size={20} aria-hidden="true" />
        </PublicLink>
      </div>
      <figure className="hero-visual">
        <ThemeImage priority {...heroImageSizes(id)} />
        {id === 'interval' && (
          <figcaption>
            {theme.note}
            <span className="hero-brackets">
              <BrandSymbol />
              <BrandSymbol />
            </span>
          </figcaption>
        )}
        {id === 'human-sample' && <figcaption>{theme.note}</figcaption>}
        {id === 'soft-landing' && (
          <p className="hero-handwriting" aria-hidden="true" lang="en">
            a softer
            <br />
            landing.
          </p>
        )}
      </figure>
      {id === 'tidal-hours' && (
        <p className="hero-handwriting" aria-hidden="true" lang="en">
          at your
          <br />
          own tide.
        </p>
      )}
      {id === 'alpine-bloom' && (
        <div className="hero-seal" aria-hidden="true" lang="en">
          <BrandSymbol />
          <span>
            {theme.english}
            <br />
            <em>in its own time.</em>
          </span>
        </div>
      )}
      {featured && <HeroFeature episode={featured} categoryName={categoryName} />}
    </section>
  );
}

function HeroFeature({ episode, categoryName }: { episode: PublicEpisodeSummary; categoryName: string }) {
  const { current, controlsFor } = usePlayback();
  const path = episodePublicPath(episode.category, episode.slug);
  const controls = current?.href === path ? controlsFor(current) : null;
  const progress = controls?.duration ? controls.position / controls.duration : 0;
  return (
    <PublicLink
      to={path}
      className="hero-feature"
      style={progress ? { '--episode-progress': `${progress * 100}%` } : undefined}
    >
      <span className="hero-feature-number">{formatEpisodeLabel(categoryName, episode.episodeNumber)}</span>
      <strong>{episode.title}</strong>
      <span className="hero-feature-action">
        <span>{episode.audioUrl ? durationLabel(episode.durationSeconds) : '先读摘要'}</span>
        <ArrowUpRight size={22} aria-hidden="true" />
      </span>
    </PublicLink>
  );
}
