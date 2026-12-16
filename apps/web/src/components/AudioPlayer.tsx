import { Button } from '@nocoo/basalt';
import { Slider } from '@nocoo/basalt/components/slider';
import { Headphones, LoaderCircle, Pause, Play, RotateCcw, Volume2, VolumeX } from '@nocoo/basalt/icons';
import * as Seek from '@nocoo/basalt/primitives/slider';
import { type ReactNode, type Ref, useEffect } from 'react';
import { formatAudioTime } from './AudioPlayer.model';
import { FramedCover } from './FramedCover';
import { type AudioControls, useAudio } from './useAudio';

export type AudioPlayerProps = {
  src: string;
  title?: string;
  coverUrl?: string;
  coverSrcSet?: string;
  coverSizes?: string;
  mediaArtworkUrl?: string;
  episodeNumber?: number;
  categoryName?: string;
  subtitle?: string;
  compact?: boolean;
  quietStatus?: boolean;
  className?: string;
  preload?: 'none' | 'metadata' | 'auto';
};

export function AudioPlayer(props: AudioPlayerProps) {
  return <LocalPlayer key={props.src} {...props} />;
}

function LocalPlayer(props: AudioPlayerProps) {
  const { src, title = '音频', categoryName, mediaArtworkUrl, preload } = props;
  const track = { src, title, categoryName, mediaArtworkUrl };
  const player = useAudio(track, preload);
  return <AudioPlayerView {...props} controls={player.controlsFor(track)} localAudio={player.audio} />;
}

export function audioStatus(controls: AudioControls) {
  if (controls.playNotice) return controls.playNotice;
  if (controls.error) return '无法播放';
  if (controls.loading) return '正在加载音频…';
  switch (controls.phase) {
    case 'playing':
      return '正在播放';
    case 'ended':
      return '播放完毕';
    case 'paused':
      return '已暂停';
    default:
      return '可收听';
  }
}

export function AudioSeek({ controls }: { controls: AudioControls }) {
  const { duration, position, finishSeek, scrubbing } = controls;
  const disabled = !duration || Boolean(controls.error);
  useEffect(
    () => () => {
      scrubbing.current = false;
    },
    [scrubbing],
  );
  return (
    <Seek.Root
      className="his-audio-seek"
      value={[position]}
      min={0}
      max={duration || 1}
      step={1}
      disabled={disabled}
      onPointerDownCapture={() => {
        if (!disabled && controls.selected) scrubbing.current = true;
      }}
      onPointerUpCapture={finishSeek}
      onPointerCancel={finishSeek}
      onLostPointerCapture={finishSeek}
      onValueChange={([value]) => controls.seek(value)}
    >
      <Seek.Track>
        <Seek.Range />
      </Seek.Track>
      <Seek.Thumb
        aria-label="播放进度（秒）"
        aria-valuetext={`${formatAudioTime(position)} / ${formatAudioTime(duration)}`}
      />
    </Seek.Root>
  );
}

export function AudioPlayerView({
  title = '音频',
  coverUrl,
  coverSrcSet,
  coverSizes,
  episodeNumber,
  categoryName,
  subtitle,
  compact = false,
  quietStatus = false,
  className = '',
  controls,
  playRef,
  localAudio,
}: AudioPlayerProps & {
  controls: AudioControls;
  playRef?: Ref<HTMLButtonElement>;
  localAudio?: ReactNode;
}) {
  const { requested, position, duration, speed, muted, loading, error, playNotice } = controls;
  const action = requested ? '暂停' : controls.phase === 'ended' ? '重播' : '播放';
  return (
    <section
      className={`his-audio-player ${compact ? 'is-compact' : ''} ${className}`}
      aria-label={`音频播放器：${title}`}
      data-state={error ? 'error' : loading ? 'loading' : controls.playing ? 'playing' : 'paused'}
    >
      {localAudio}
      {coverUrl && (
        <FramedCover
          className="his-audio-cover"
          src={coverUrl}
          srcSet={coverSrcSet}
          sizes={coverSizes}
          title={title}
          episodeNumber={episodeNumber}
          categoryName={categoryName}
          alt=""
          draggable={false}
        />
      )}
      <div className="his-audio-body">
        {localAudio && (
          <div className="his-audio-heading">
            <span className="his-audio-kicker">
              <Headphones size={13} aria-hidden="true" /> HIS.FM / LISTEN
            </span>
            <strong className="his-audio-title">{title}</strong>
            {subtitle && <span className="his-audio-subtitle">{subtitle}</span>}
          </div>
        )}
        <div className="his-audio-main">
          <Button
            ref={playRef}
            className="his-audio-play"
            variant="default"
            size="icon"
            aria-label={action}
            title={action}
            disabled={Boolean(error)}
            onClick={controls.toggle}
          >
            {quietStatus && loading && !error ? (
              <LoaderCircle className="his-audio-play-spinner" aria-hidden="true" />
            ) : requested ? (
              <Pause aria-hidden="true" />
            ) : (
              <Play aria-hidden="true" />
            )}
          </Button>
          <div className="his-audio-timeline">
            <AudioSeek controls={controls} />
            <div className="his-audio-times">
              <span>{formatAudioTime(position)}</span>
              <span>{duration ? formatAudioTime(duration) : '—:——'}</span>
            </div>
          </div>
        </div>
        <div className="his-audio-toolbar">
          <div className="his-audio-volume">
            <Button
              className="his-audio-tool"
              variant="ghost"
              size="icon"
              aria-label="静音"
              title={muted ? '取消静音' : '静音'}
              aria-pressed={muted}
              onClick={controls.toggleMute}
            >
              {muted ? <VolumeX aria-hidden="true" /> : <Volume2 aria-hidden="true" />}
            </Button>
            <Slider
              className="his-audio-volume-slider"
              aria-label="音量（百分比）"
              value={[controls.volume]}
              min={0}
              max={100}
              step={1}
              onValueChange={([value]) => controls.changeVolume(value)}
            />
          </div>
          <span
            className={`his-audio-status${quietStatus && !playNotice ? ' is-visually-hidden' : ''}`}
            role="status"
            aria-live="polite"
          >
            {localAudio && !loading && !error && !playNotice && !requested
              ? quietStatus
                ? ''
                : '准备好，慢慢听'
              : audioStatus(controls)}
            {localAudio && loading && !error && !quietStatus && <LoaderCircle size={12} aria-hidden="true" />}
          </span>
          <Button
            className="his-audio-tool his-audio-speed"
            variant="ghost"
            size="sm"
            aria-label={`播放速度 ${speed}×，点击切换`}
            title="切换播放速度：0.75 / 1 / 1.25 / 1.5 / 2 倍"
            onClick={controls.cycleSpeed}
          >
            {speed}×
          </Button>
        </div>
        {error && (
          <div className="his-audio-error">
            <span role="alert">{error}</span>
            <Button variant="outline" size="sm" className="his-audio-retry" onClick={controls.retry}>
              <RotateCcw size={14} aria-hidden="true" /> 重试
            </Button>
          </div>
        )}
      </div>
    </section>
  );
}
