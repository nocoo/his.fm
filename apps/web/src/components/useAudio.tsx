import { type SyntheticEvent, useCallback, useEffect, useRef, useState } from 'react';
import { audioErrorMessage } from './AudioPlayer.model';
import { clearMediaMetadata, setMediaMetadata } from './services/media-session';

export type AudioTrack = {
  src: string;
  title: string;
  categoryName?: string;
  mediaArtworkUrl?: string;
  durationSeconds?: number;
  href?: string;
};

type Phase = 'ready' | 'starting' | 'playing' | 'paused' | 'ended';
const SPEEDS = [0.75, 1, 1.25, 1.5, 2];
let activeAudio: HTMLAudioElement | null = null;

export function useAudio(fixedTrack?: AudioTrack, preload: 'none' | 'metadata' | 'auto' = 'metadata') {
  const audioRef = useRef<HTMLAudioElement>(null);
  const metadata = useRef<MediaMetadata | null>(null);
  const scrubbing = useRef(false);
  const [selection, setSelection] = useState<AudioTrack>();
  const current = fixedTrack ?? selection;
  const [phase, setPhase] = useState<Phase>('ready');
  const [cue, setCue] = useState<{ src: string; seconds: number }>();
  const [buffering, setBuffering] = useState(false);
  const [loading, setLoading] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(1);
  const [muted, setMuted] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [error, setError] = useState('');
  const [playNotice, setPlayNotice] = useState('');

  useEffect(() => {
    const audio = audioRef.current;
    return () => {
      audio?.pause();
      if (activeAudio === audio) activeAudio = null;
      clearMediaMetadata(metadata.current);
    };
  }, []);

  useEffect(() => {
    if (!buffering) {
      setLoading(false);
      return;
    }
    const timer = window.setTimeout(() => setLoading(true), 200);
    return () => window.clearTimeout(timer);
  }, [buffering]);

  const { title, categoryName, mediaArtworkUrl } = current ?? {};
  useEffect(() => {
    if (activeAudio === audioRef.current && title) {
      metadata.current = setMediaMetadata(title, categoryName, mediaArtworkUrl);
    }
  }, [title, categoryName, mediaArtworkUrl]);

  const select = useCallback((track: AudioTrack) => {
    const audio = audioRef.current;
    if (!audio || audio.getAttribute('src') === track.src) return audio;
    clearMediaMetadata(metadata.current);
    if (activeAudio === audio) activeAudio = null;
    scrubbing.current = false;
    setPhase('ready');
    setError('');
    setPlayNotice('');
    setPosition(0);
    setDuration(0);
    setBuffering(false);
    setSelection(track);
    // Assign synchronously so play() stays inside the initiating gesture on iOS.
    audio.src = track.src;
    return audio;
  }, []);

  const syncDuration = (e: SyntheticEvent<HTMLAudioElement>) => {
    const value = e.currentTarget.duration;
    setDuration(Number.isFinite(value) && value > 0 ? value : 0);
  };
  function loadMetadata(event: SyntheticEvent<HTMLAudioElement>) {
    syncDuration(event);
    const audio = event.currentTarget;
    if (cue && cue.src === audio.getAttribute('src')) {
      audio.currentTime = cue.seconds;
      setPosition(cue.seconds);
      setCue(undefined);
    }
  }
  const stopLoading = () => setBuffering(false);
  const startLoading = () => setBuffering(true);

  function retry() {
    const audio = audioRef.current;
    if (!audio) return;
    setError('');
    setPlayNotice('');
    setPosition(0);
    setDuration(0);
    audio.preload = 'metadata';
    audio.load();
  }

  async function togglePlayback(track: AudioTrack) {
    const audio = select(track);
    if (!audio) return;
    setPlayNotice('');
    if (!audio.paused) {
      audio.pause();
      setPhase('paused');
      stopLoading();
      return;
    }
    if (audio.error) retry();
    if (audio.ended) audio.currentTime = 0;
    setPhase('starting');
    startLoading();
    try {
      await audio.play();
    } catch (cause) {
      if (
        audioRef.current !== audio ||
        audio.getAttribute('src') !== track.src ||
        (cause instanceof DOMException && cause.name === 'AbortError')
      )
        return;
      setPhase('paused');
      stopLoading();
      if (audio.error) setError(audioErrorMessage(audio.error.code));
      else setPlayNotice('播放未能开始，请再次点击播放。');
    }
  }

  function finishSeek() {
    scrubbing.current = false;
    if (audioRef.current) setPosition(audioRef.current.currentTime);
  }

  function controlsFor(track: AudioTrack) {
    const selected = current?.src === track.src;
    const length = (selected && duration) || track.durationSeconds || 0;
    const state = selected ? phase : 'ready';
    return {
      selected,
      phase: state,
      requested: state === 'playing' || state === 'starting',
      playing: state === 'playing' && !buffering,
      loading: selected && loading && buffering,
      position: cue?.src === track.src ? cue.seconds : selected ? position : 0,
      duration: length,
      error: selected ? error : '',
      playNotice: selected ? playNotice : '',
      toggle: () => void togglePlayback(track),
      retry,
      scrubbing,
      finishSeek,
      seek(value: number) {
        const audio = audioRef.current;
        if (!audio || !length) return;
        const next = Math.max(0, Math.min(length, value));
        if (!selected || !duration) {
          setCue({ src: track.src, seconds: next });
          return;
        }
        audio.currentTime = next;
        setPosition(next);
        if (state === 'ended') setPhase('paused');
      },
      muted: muted || volume === 0,
      volume: muted ? 0 : Math.round(volume * 100),
      toggleMute() {
        const audio = audioRef.current;
        if (!audio) return;
        const nextMuted = !audio.muted && audio.volume !== 0;
        if (audio.volume === 0) audio.volume = 1;
        audio.muted = nextMuted;
        setVolume(audio.volume);
        setMuted(nextMuted);
      },
      changeVolume(percent: number) {
        const audio = audioRef.current;
        if (!audio) return;
        audio.volume = percent / 100;
        audio.muted = false;
        setVolume(audio.volume);
        setMuted(false);
      },
      speed,
      cycleSpeed() {
        const audio = audioRef.current;
        if (!audio) return;
        const next = SPEEDS[(SPEEDS.indexOf(audio.playbackRate) + 1) % SPEEDS.length];
        audio.defaultPlaybackRate = next;
        audio.playbackRate = next;
        setSpeed(next);
      },
    };
  }

  const audio = (
    // biome-ignore lint/a11y/useMediaCaption: The episode provides the surrounding text.
    <audio
      ref={audioRef}
      src={fixedTrack?.src}
      preload={preload}
      hidden
      onLoadStart={(e) =>
        setBuffering(!e.currentTarget.paused || (Boolean(fixedTrack) && preload !== 'none'))
      }
      onLoadedMetadata={loadMetadata}
      onDurationChange={syncDuration}
      onCanPlay={stopLoading}
      onPlaying={(e) => {
        if (e.currentTarget.paused) return;
        setPhase('playing');
        stopLoading();
      }}
      onWaiting={startLoading}
      onSeeking={startLoading}
      onSeeked={() => {
        stopLoading();
        if (!scrubbing.current) finishSeek();
      }}
      onPlay={(e) => {
        if (e.currentTarget.paused) return;
        if (activeAudio && activeAudio !== e.currentTarget) activeAudio.pause();
        activeAudio = e.currentTarget;
        if (title) metadata.current = setMediaMetadata(title, categoryName, mediaArtworkUrl);
        setPhase('starting');
      }}
      onPause={(e) => {
        if (!e.currentTarget.paused) return;
        stopLoading();
        setPhase((prev) => (prev === 'ready' ? prev : 'paused'));
      }}
      onEnded={() => {
        setPhase('ended');
        stopLoading();
      }}
      onTimeUpdate={(e) => !scrubbing.current && setPosition(e.currentTarget.currentTime)}
      onVolumeChange={(e) => {
        setVolume(e.currentTarget.volume);
        setMuted(e.currentTarget.muted);
      }}
      onRateChange={(e) => setSpeed(e.currentTarget.playbackRate)}
      onError={(e) => {
        clearMediaMetadata(metadata.current);
        if (activeAudio === e.currentTarget) activeAudio = null;
        setError(audioErrorMessage(e.currentTarget.error?.code));
        stopLoading();
        setPhase((prev) => (prev === 'ready' ? prev : 'paused'));
      }}
    />
  );
  return { audio, current, controlsFor, select, started: phase !== 'ready' && phase !== 'ended' };
}

export type AudioControls = ReturnType<ReturnType<typeof useAudio>['controlsFor']>;
