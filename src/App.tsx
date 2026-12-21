import { useEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { Check, LoaderCircle, LogOut, Pause, Play, SlidersHorizontal, Volume2, VolumeX } from 'lucide-react';
import { AUDIO_PROFILES, AdaptiveAudioDsp, loadSavedAudioProfile, saveAudioProfile, type AudioProfileId } from './lib/audioDsp';
import { openMediaSourceStream } from './lib/api';
import { normalizeResolverResult } from './lib/normalize';
import { loadWithShaka, isDashSource } from './lib/shakaPlayback';
import { qualityRank, formatQualityLabel } from './lib/quality';
import { isEnglishCode } from './lib/language';
import { waitForDecodedAudio } from './lib/audioGuard';
import type { StreamSource, SubtitleTrack } from './types';
import PausedExperience from './PausedExperience';

const query = new URLSearchParams(window.location.search);
const parts = window.location.pathname.split('/').filter(Boolean);
const mediaType: 'movie' | 'tv' = parts[0] === 'tv' || query.get('type') === 'tv' ? 'tv' : 'movie';
const tmdbId = parts[1] || query.get('id') || '';
const season = Number(parts[2] || query.get('season') || 1);
const episode = Number(parts[3] || query.get('episode') || 1);
const api = (query.get('api') || import.meta.env.VITE_SOURCE_API_URL || 'https://media-source-aggregator-1.onrender.com').replace(/\/+$/, '');
const title = query.get('title') || 'Lumina Player';
const parentOrigin = import.meta.env.VITE_PARENT_SITE_URL?.replace(/\/+$/, '') || '*';
const tmdbToken = import.meta.env.VITE_TMDB_API_READ_ACCESS_TOKEN || '';

function isMkv(source: StreamSource) {
  return /matroska|mkv/i.test([source.sourceType, source.mimeType, source.url].join(' '));
}
function isHls(source: StreamSource) {
  return /hls|mpegurl|m3u8/i.test([source.sourceType, source.mimeType, source.url].join(' '));
}
function isMp4(source: StreamSource) {
  return /mp4|m4v/i.test([source.sourceType, source.mimeType, source.url].join(' '));
}
function isWebm(source: StreamSource) {
  return /webm/i.test([source.sourceType, source.mimeType, source.url].join(' '));
}
function isDash(source: StreamSource) {
  return isDashSource(source.url, source.mimeType, source.sourceType);
}
function isSupportedTestFormat(source: StreamSource) {
  return isHls(source) || isDash(source) || isMkv(source) || isMp4(source) || isWebm(source);
}
function formatName(source: StreamSource) {
  if (isHls(source)) return 'HLS';
  if (isDash(source)) return 'DASH';
  if (isMkv(source)) return 'MKV';
  if (isWebm(source)) return 'WebM';
  if (isMp4(source)) return /\.m4v(?:[?#]|$)/i.test(source.directUrl || source.url) ? 'M4V' : 'MP4';
  return 'Unsupported';
}
function requiresProxyForHeaders(source: StreamSource) {
  const names = Object.keys(source.headers || {}).map(name => name.toLowerCase());
  if (!names.length) return false;
  // Native video elements cannot attach custom headers at all. Shaka can
  // attach ordinary headers, but browsers reserve these request headers.
  if (!isHls(source) && !isDash(source)) return true;
  return names.some(name =>
    ['accept-encoding', 'access-control-request-headers', 'access-control-request-method',
      'connection', 'content-length', 'cookie', 'cookie2', 'host', 'origin', 'referer',
      'transfer-encoding', 'user-agent'].includes(name) ||
    name.startsWith('sec-') || name.startsWith('proxy-')
  );
}
function hasHeadersThatNeedProxy(source: StreamSource) {
  return Object.keys(source.headers || {}).length > 0 &&
    ((!isHls(source) && !isDash(source)) || requiresProxyForHeaders(source));
}

function isMobilePlayback() {
  const ua = navigator.userAgent || '';
  const touchMac = /Macintosh/i.test(ua) && navigator.maxTouchPoints > 1;
  return /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || touchMac;
}

function estimatedNetworkQualityCap(): number {
  const connection = (navigator as Navigator & {
    connection?: { downlink?: number; effectiveType?: string; saveData?: boolean };
  }).connection;
  if (!connection) return 0;
  let mbps = Number(connection.downlink || 0);
  const type = String(connection.effectiveType || '').toLowerCase();
  if (type === 'slow-2g') mbps = Math.min(mbps || 0.35, 0.35);
  else if (type === '2g') mbps = Math.min(mbps || 0.7, 0.7);
  else if (type === '3g') mbps = Math.min(mbps || 2, 2);
  else if (!mbps && type === '4g') mbps = 5;
  if (connection.saveData) mbps = Math.min(mbps || 1.5, 1.5);
  if (!mbps) return 0;
  // Reserve bandwidth for audio, protocol overhead and normal network variation.
  if (mbps >= 24) return 2160;
  if (mbps >= 14) return 1440;
  if (mbps >= 8) return 1080;
  if (mbps >= 4.5) return 720;
  if (mbps >= 2.8) return 576;
  if (mbps >= 1.8) return 480;
  if (mbps >= 1.1) return 380;
  return 360;
}

function enableNativeAudioTrack(video: HTMLVideoElement): void {
  const tracks = (video as HTMLVideoElement & {
    audioTracks?: { length: number; [index: number]: { language?: string; enabled: boolean } };
  }).audioTracks;
  if (!tracks?.length) return;
  let chosen = -1;
  for (let index = 0; index < tracks.length; index++) {
    const track = tracks[index];
    if (track.enabled && chosen < 0) chosen = index;
    if (String(track.language || '').toLowerCase().startsWith('en')) {
      chosen = index;
      break;
    }
  }
  if (chosen < 0) chosen = 0;
  for (let index = 0; index < tracks.length; index++) tracks[index].enabled = index === chosen;
}

function getBufferedAhead(video: HTMLVideoElement): number {
  const current = Number.isFinite(video.currentTime) ? video.currentTime : 0;
  try {
    for (let index = video.buffered.length - 1; index >= 0; index--) {
      const start = video.buffered.start(index);
      const end = video.buffered.end(index);
      if (current >= start - 0.5 && current <= end + 0.5) return Math.max(0, end - current);
      if (end < current) break;
    }
  } catch { /* Some mobile media engines expose incomplete TimeRanges. */ }
  return 0;
}

async function waitForBufferedAhead(
  video: HTMLVideoElement,
  targetSeconds: number,
  timeoutMs = 18000,
  cancelled: () => boolean = () => false,
): Promise<number> {
  const target = Math.max(3, targetSeconds);
  return new Promise(resolve => {
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      window.clearInterval(poll);
      window.clearTimeout(timeout);
      video.removeEventListener('progress', check);
      video.removeEventListener('canplay', check);
      video.removeEventListener('timeupdate', check);
      video.removeEventListener('loadeddata', check);
      resolve(getBufferedAhead(video));
    };
    const check = () => {
      if (cancelled()) return finish();
      const ahead = getBufferedAhead(video);
      const remaining = Number.isFinite(video.duration) ? Math.max(0, video.duration - video.currentTime) : Infinity;
      const needed = Math.min(target, remaining);
      if (video.ended || (ahead >= needed && ahead >= Math.min(3, needed)) ||
          (video.readyState >= HTMLMediaElement.HAVE_ENOUGH_DATA && ahead >= Math.min(4, needed))) finish();
    };
    const poll = window.setInterval(check, 250);
    const timeout = window.setTimeout(finish, timeoutMs);
    video.addEventListener('progress', check);
    video.addEventListener('canplay', check);
    video.addEventListener('timeupdate', check);
    video.addEventListener('loadeddata', check);
    check();
  });
}

function mobileStartupBufferTarget(): number {
  const connection = (navigator as Navigator & {
    connection?: { downlink?: number; effectiveType?: string };
  }).connection;
  const type = String(connection?.effectiveType || '').toLowerCase();
  const downlink = Number(connection?.downlink || 0);
  if (type === 'slow-2g' || type === '2g' || type === '3g' || (downlink > 0 && downlink < 2)) return 6;
  return isMobilePlayback() ? 10 : 12;
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement>(null);
  const shakaRef = useRef<Awaited<ReturnType<typeof loadWithShaka>> | null>(null);
  const [busy, setBusy] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');
  const [autoplayBlocked, setAutoplayBlocked] = useState(false);
  const [selected, setSelected] = useState<StreamSource | null>(null);
  const [sourceCount, setSourceCount] = useState(0);
  const [returnedSourceCount, setReturnedSourceCount] = useState(0);
  const [sourceSummary, setSourceSummary] = useState('');
  const [quality, setQuality] = useState('');
  const [clock, setClock] = useState(0);
  const [duration, setDuration] = useState(0);
  const [controls, setControls] = useState(true);
  const [volume, setVolume] = useState(1);
  const [sources, setSources] = useState<StreamSource[]>([]);
  const [subtitles] = useState<SubtitleTrack[]>([]);
  const [activeDockMenu, setActiveDockMenu] = useState<null | 'audioMode'>(null);
  const [overlayMounted, setOverlayMounted] = useState(false);
  const [tmdbTitle, setTmdbTitle] = useState('');
  const [meta, setMeta] = useState<{ overview: string; poster: string; backdrop: string; year: string; genre: string; rating: string; cast: string[]; episodeTitle: string; episodeOverview: string; numberOfSeasons?: number; numberOfEpisodes?: number }>({
    overview: '', poster: '', backdrop: '', year: '', genre: '', rating: '', cast: [], episodeTitle: '', episodeOverview: '',
  });
  const [nextEpisode, setNextEpisode] = useState<{ season: number; episode: number; name?: string } | null>(null);
  const [nextVisible, setNextVisible] = useState(false);
  const [nextSeconds, setNextSeconds] = useState(15);
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsTimer = useRef<number | null>(null);
  const activeSourceRef = useRef<StreamSource | null>(null);
  const manualSwitchRef = useRef(false);
  const [sourceNotice, setSourceNotice] = useState('');
  const noticeTimerRef = useRef<number | null>(null);
  const manualFailureHandlerRef = useRef<(() => void) | null>(null);
  const dspRef = useRef<AdaptiveAudioDsp | null>(null);
  const audioVerifiedRef = useRef(false);
  const pendingAudioPlayRef = useRef<(() => Promise<void>) | null>(null);
  const [audioProfile, setAudioProfile] = useState<AudioProfileId>(() => loadSavedAudioProfile());
  const [dspStatus, setDspStatus] = useState<'active' | 'native-fallback'>('native-fallback');



  const brand = query.get('brand') || query.get('logo') || 'LUMINA';
  const brandMark = query.get('mark') || (brand === 'Disney' ? 'D' : brand.slice(0, 1));
  const accentColor = (query.get('color') || 'ffffff').replace('#', '');
  const accentCss = '#' + (/^[0-9a-f]{3,8}$/i.test(accentColor) ? accentColor : 'ffffff');
  const activeSourceIndex = selected ? Math.max(0, sources.findIndex(item => item.id === selected.id)) : 0;

  useEffect(() => {
    if (!tmdbId || !/^\d+$/.test(tmdbId) || !tmdbToken) return;
    const controller = new AbortController();
    const headers = { Authorization: 'Bearer ' + tmdbToken, accept: 'application/json' };
    void (async () => {
      try {
        const endpoint = mediaType === 'tv' ? `https://api.themoviedb.org/3/tv/${tmdbId}` : `https://api.themoviedb.org/3/movie/${tmdbId}`;
        const response = await fetch(endpoint + '?append_to_response=credits', { headers, signal: controller.signal });
        if (!response.ok) return;
        const data = await response.json();
        const episodeData = mediaType === 'tv'
          ? await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${season}/episode/${episode}`, { headers, signal: controller.signal }).then(r => r.ok ? r.json() : null).catch(() => null)
          : null;
        setTmdbTitle(data.title || data.name || '');
        setMeta({
          overview: data.overview || '',
          poster: data.poster_path ? 'https://image.tmdb.org/t/p/w780' + data.poster_path : '',
          backdrop: data.backdrop_path ? 'https://image.tmdb.org/t/p/original' + data.backdrop_path : '',
          year: String((data.release_date || data.first_air_date || '').slice(0, 4)),
          genre: (data.genres || []).slice(0, 3).map((item: any) => item.name).join(' · '),
          rating: data.vote_average ? Number(data.vote_average).toFixed(1) : '',
          cast: (data.credits?.cast || []).slice(0, 8).map((person: any) => person.name).filter(Boolean),
          episodeTitle: episodeData?.name || '',
          episodeOverview: episodeData?.overview || '',
          numberOfSeasons: data.number_of_seasons,
          numberOfEpisodes: data.number_of_episodes,
        });
      } catch { /* metadata is optional */ }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (mediaType !== 'tv' || !tmdbId || !/^\d+$/.test(tmdbId) || !tmdbToken) return;
    const controller = new AbortController();
    const headers = { Authorization: 'Bearer ' + tmdbToken, accept: 'application/json' };
    void (async () => {
      try {
        const response = await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${season}`, { headers, signal: controller.signal });
        if (!response.ok) return;
        const data = await response.json();
        const episodes = data.episodes || [];
        const index = episodes.findIndex((item: any) => item.episode_number === episode);
        const next = episodes[index + 1];
        if (next) setNextEpisode({ season, episode: next.episode_number, name: next.name });
        else if (season < (meta.numberOfSeasons || 0)) {
          const responseNext = await fetch(`https://api.themoviedb.org/3/tv/${tmdbId}/season/${season + 1}`, { headers, signal: controller.signal });
          if (responseNext.ok) {
            const nextSeason = await responseNext.json();
            const first = (nextSeason.episodes || [])[0];
            setNextEpisode(first ? { season: season + 1, episode: first.episode_number, name: first.name } : null);
          }
        } else setNextEpisode(null);
      } catch { /* optional next episode data */ }
    })();
    return () => controller.abort();
  }, [season, episode, meta.numberOfSeasons]);

  const advanceEpisode = () => {
    if (!nextEpisode) return;
    const url = new URL(window.location.href);
    if (url.pathname.split('/').filter(Boolean).length >= 4) url.pathname = `/tv/${tmdbId}/${nextEpisode.season}/${nextEpisode.episode}`;
    else {
      url.searchParams.set('type', 'tv');
      url.searchParams.set('id', tmdbId);
      url.searchParams.set('season', String(nextEpisode.season));
      url.searchParams.set('episode', String(nextEpisode.episode));
    }
    window.location.assign(url.toString());
  };

  useEffect(() => {
    if (!nextVisible || !nextEpisode) return;
    if (nextSeconds <= 0) { advanceEpisode(); return; }
    const timer = window.setTimeout(() => setNextSeconds(value => value - 1), 1000);
    return () => window.clearTimeout(timer);
  }, [nextVisible, nextSeconds, nextEpisode]);

  const revealControls = () => {
    setControlsVisible(true);
    if (controlsTimer.current !== null) window.clearTimeout(controlsTimer.current);
    controlsTimer.current = window.setTimeout(() => {
      if (!videoRef.current?.paused) setControlsVisible(false);
    }, 4000);
  };
  useEffect(() => () => { if (controlsTimer.current !== null) window.clearTimeout(controlsTimer.current); if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current); }, []);
  const showSourceNotice = (message: string) => {
    setSourceNotice(message);
    if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
    noticeTimerRef.current = window.setTimeout(() => setSourceNotice(''), 5000);
  };

  useEffect(() => {
    saveAudioProfile(audioProfile);
    if (dspRef.current && videoRef.current) dspRef.current.setProfile(audioProfile);
  }, [audioProfile]);

  useEffect(() => () => { dspRef.current?.destroy(); dspRef.current = null; }, []);

  const ensureDspEngaged = (profile: AudioProfileId) => {
    const video = videoRef.current;
    if (!video) return;
    // Mobile browsers can suspend Web Audio during autoplay, calls and
    // background transitions. Keep the media element's native audio route
    // on mobile so the user never loses sound when an AudioContext is paused.
    if (isMobilePlayback()) {
      setDspStatus('native-fallback');
      return;
    }
    if (profile === 'studio') {
      if (dspRef.current?.isAttachedTo(video)) {
        dspRef.current.setProfile('studio');
        setDspStatus('active');
      } else setDspStatus('native-fallback');
      return;
    }
    if (!dspRef.current) dspRef.current = new AdaptiveAudioDsp();
    if (dspRef.current.attach(video, profile)) {
      void dspRef.current.resume();
      setDspStatus('active');
    } else setDspStatus('native-fallback');
  };

  const selectAudioProfile = (profile: AudioProfileId) => {
    setAudioProfile(profile);
    ensureDspEngaged(profile);
    setActiveDockMenu(null);
  };
  useEffect(() => {
    if (!overlayMounted || busy || error) return;
    const frame = window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.paused-overlay .paused-primary')?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [overlayMounted, busy, error]);
  useEffect(() => {
    if (!playing) return;
    if (controlsTimer.current !== null) window.clearTimeout(controlsTimer.current);
    controlsTimer.current = window.setTimeout(() => setControlsVisible(false), 4000);
    return () => { if (controlsTimer.current !== null) window.clearTimeout(controlsTimer.current); };
  }, [playing]);

  const selectSource = async (source: StreamSource) => {
    const video = videoRef.current;
    const previous = activeSourceRef.current || selected;
    if (!video || !previous || source.id === previous.id || manualSwitchRef.current) return;
    const resumeAt = video.currentTime || clock || 0;
    const previousVolume = video.volume;
    manualSwitchRef.current = true;
    setOverlayMounted(false);
    setActiveDockMenu(null);
    setSourceNotice('');
    setBusy(true);
    setError('');
    video.pause();

    const destroyCurrent = async () => {
      if (manualFailureHandlerRef.current) {
        video.removeEventListener('error', manualFailureHandlerRef.current);
        manualFailureHandlerRef.current = null;
      }
      const player = shakaRef.current;
      shakaRef.current = null;
      if (player) { try { await player.destroy(); } catch { /* continue cleanup */ } }
      video.pause();
      video.removeAttribute('src');
      video.replaceChildren();
      video.load();
    };

    const waitForReady = async () => {
      if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) return;
      await new Promise<void>((resolve, reject) => {
        let settled = false;
        const timeout = window.setTimeout(() => finish(new Error('Source did not become ready in time')), 15000);
        const onReady = () => finish();
        const onError = () => finish(new Error('The browser could not decode or load this source'));
        const finish = (reason?: Error) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timeout);
          video.removeEventListener('canplay', onReady);
          video.removeEventListener('loadeddata', onReady);
          video.removeEventListener('error', onError);
          reason ? reject(reason) : resolve();
        };
        video.addEventListener('canplay', onReady, { once: true });
        video.addEventListener('loadeddata', onReady, { once: true });
        video.addEventListener('error', onError, { once: true });
      });
    };

    const seekTo = async (position: number) => {
      if (!(position > 0) || !Number.isFinite(position)) return;
      const target = Math.min(position, Number.isFinite(video.duration) && video.duration > 0 ? Math.max(0, video.duration - 0.5) : position);
      if (Math.abs(video.currentTime - target) < 0.75) return;
      await new Promise<void>(resolve => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          window.clearTimeout(timer);
          video.removeEventListener('seeked', finish);
          resolve();
        };
        const timer = window.setTimeout(finish, 7000);
        video.addEventListener('seeked', finish, { once: true });
        try { video.currentTime = target; } catch { finish(); }
      });
    };

    const loadCandidate = async (candidate: StreamSource, position: number, onFatal?: (reason: string) => void, audioRetry = 0): Promise<boolean> => {
      const playbackSource = candidate.proxyUrl && requiresProxyForHeaders(candidate)
        ? { ...candidate, url: candidate.proxyUrl } : candidate;
      audioVerifiedRef.current = false;
      pendingAudioPlayRef.current = null;
      video.preload = 'auto';
      video.defaultMuted = false;
      video.volume = previousVolume;
      video.muted = false;
      if (isHls(candidate) || isDash(candidate)) {
        shakaRef.current = await loadWithShaka(video, playbackSource, (message, fatal = true) => {
          if (fatal) onFatal?.('Stream playback error: ' + message);
        });
      } else {
        video.src = playbackSource.url;
        video.load();
      }
      await waitForReady();
      enableNativeAudioTrack(video);
      await seekTo(position);

      const verifyAfterPlay = async () => {
        const hasAudio = await waitForDecodedAudio(video, () => {
          try {
            return Boolean(shakaRef.current?.getVariantTracks().some(track =>
              track.active && track.audioId !== null && track.audioId !== undefined
            ));
          } catch { return false; }
        });
        if (!hasAudio || video.muted || video.volume <= 0) {
          video.pause();
          audioVerifiedRef.current = false;
          throw new Error('No usable audio track was detected after playback started');
        }
        audioVerifiedRef.current = true;
        pendingAudioPlayRef.current = null;
        setAutoplayBlocked(false);
        if (audioProfile !== 'studio') ensureDspEngaged(audioProfile);
        setPlaying(true);
        return true;
      };

      try {
        await video.play();
        await verifyAfterPlay();
      } catch (reason) {
        if (reason instanceof DOMException && reason.name === 'NotAllowedError') {
          // Keep the source loaded, but do not mark it as playing until the
          // user gesture starts playback and the audio guard passes.
          pendingAudioPlayRef.current = async () => {
            try {
              video.defaultMuted = false;
              video.muted = false;
              await video.play();
              await verifyAfterPlay();
              setBusy(false);
              setError('');
            } catch (audioError) {
              video.pause();
              audioVerifiedRef.current = false;
              if (audioError instanceof Error &&
                  audioError.message.includes('No usable audio track') && audioRetry < 1) {
                await destroyCurrent();
                await loadCandidate(candidate, position, onFatal, audioRetry + 1);
                return;
              }
              await restorePrevious(
                audioError instanceof Error ? audioError.message : 'Audio could not be verified',
                video.currentTime || resumeAt
              );
            }
          };
          setAutoplayBlocked(true);
          return false;
        }
        if (reason instanceof Error && reason.message.includes('No usable audio track')) {
          if (audioRetry < 1) {
            await destroyCurrent();
            return loadCandidate(candidate, position, onFatal, audioRetry + 1);
          }
        }
        throw reason;
      }
      return true;
    };
    let restoring = false;
    const restorePrevious = async (reason: string, position = video.currentTime || resumeAt) => {
      if (restoring) return;
      restoring = true;
      manualSwitchRef.current = true;
      try {
        await destroyCurrent();
        const restoredWithGesture = await loadCandidate(previous, position);
        activeSourceRef.current = previous;
        setSelected(previous);
        setQuality(previous.quality || 'Unknown');
        setBusy(false);
        setError('');
        setAutoplayBlocked(!restoredWithGesture);
        showSourceNotice('That source could not be played. Continuing with your previous source.');
      } catch {
        setBusy(false);
        setError('Playback was interrupted because the selected source and the previous source are no longer available.');
      } finally {
        manualSwitchRef.current = false;
        restoring = false;
      }
    };

    try {
      await destroyCurrent();
      let fatalDuringLoad = '';
      const startedWithGesture = await loadCandidate(source, resumeAt, reason => {
        if (manualSwitchRef.current) fatalDuringLoad = reason;
        else void restorePrevious(reason);
      });
      if (fatalDuringLoad) throw new Error(fatalDuringLoad);
      activeSourceRef.current = source;
      setSelected(source);
      setQuality(source.quality || 'Unknown');
      setBusy(false);
      setError('');
      setAutoplayBlocked(!startedWithGesture);
      const onSelectedSourceFailure = () => {
        if (manualSwitchRef.current) return;
        void restorePrevious('Selected source failed during playback', video.currentTime || resumeAt);
      };
      manualFailureHandlerRef.current = onSelectedSourceFailure;
      video.addEventListener('error', onSelectedSourceFailure);
    } catch (switchError) {
      await restorePrevious(switchError instanceof Error ? switchError.message : String(switchError), resumeAt);
    } finally {
      manualSwitchRef.current = false;
    }
  };

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !tmdbId) {
      setBusy(false);
      setError('A TMDB media ID is required.');
      return;
    }

    let closed = false;
    let selectedOnce = false;
    let collectionTimer = 0;
    let sourceList: StreamSource[] = [];
    let socket: WebSocket | null = null;
    let candidateQueue: StreamSource[] = [];
    let activeCandidateIndex = -1;
    let attemptId = 0;
    let activeVideoErrorHandler: (() => void) | null = null;
    let adaptiveWaitTimer: number | null = null;
    let lastAdaptiveSwitchAt = 0;

    const clearActivePlayback = async () => {
      if (activeVideoErrorHandler) {
        video.removeEventListener('error', activeVideoErrorHandler);
        activeVideoErrorHandler = null;
      }
      const player = shakaRef.current;
      shakaRef.current = null;
      if (player) {
        try { await player.destroy(); } catch { /* continue to next source */ }
      }
      video.pause();
      video.removeAttribute('src');
      video.replaceChildren();
      video.load();
    };

    const unavailableMessage = mediaType === 'tv'
      ? `Episode ${episode} is not yet available on Lumina`
      : 'Movie is not yet available on Lumina';

    const tryNextSource = async (reason: string, failedAttempt: number) => {
      if (closed || manualSwitchRef.current || failedAttempt !== attemptId) return;
      const nextIndex = activeCandidateIndex + 1;
      if (nextIndex >= candidateQueue.length) {
        setBusy(false);
        setError(unavailableMessage);
        return;
      }
      // Tell the viewer why playback is changing before the next source loads.
      showSourceNotice(nextIndex === 1
        ? 'Primary Server Failed, Trying alternative'
        : 'Alternative Server Failed, Trying another alternative');
      activeCandidateIndex = nextIndex;
      const next = candidateQueue[nextIndex];
      setBusy(true);
      setError('');
      setAutoplayBlocked(false);
      setSelected(next);
      setQuality(next.quality || 'Unknown');
      activeSourceRef.current = next;
      await clearActivePlayback();
      if (closed || failedAttempt !== attemptId) return;
      setError('');
      void start(next);
    };

    const chooseBest = () => {
      if (closed || selectedOnce) return;
      const candidates = [...new Map(sourceList
        .filter(isSupportedTestFormat)
        .sort((a, b) => Number(isEnglishCode(b.languageCode || b.language)) - Number(isEnglishCode(a.languageCode || a.language)) ||
          qualityRank(b.quality || b.advertisedQuality) - qualityRank(a.quality || a.advertisedQuality))
        .map(source => [`${source.url}| ${source.proxyUrl || ''}`, source])).values()];
      candidateQueue = candidates;
      setSources(candidates);
      if (!candidates.length) {
        selectedOnce = true;
        setBusy(false);
        setError(unavailableMessage);
        return;
      }
      selectedOnce = true;
      activeCandidateIndex = 0;
      const networkCap = estimatedNetworkQualityCap();
      const englishCandidates = candidates.filter(source => isEnglishCode(source.languageCode || source.language));
      const preferredPool = englishCandidates.length ? englishCandidates : candidates;
      const best = networkCap
        ? preferredPool.find(source => {
            const rank = qualityRank(source.quality || source.advertisedQuality);
            return rank > 0 && rank <= networkCap;
          }) || [...preferredPool].sort((a, b) =>
            qualityRank(a.quality || a.advertisedQuality) - qualityRank(b.quality || b.advertisedQuality)
          )[0]
        : candidates[0];
      // Put the selected best candidate first, then preserve all other viable
      // candidates as fallbacks so a failed primary never skips earlier entries.
      candidateQueue = [best, ...candidates.filter(source => source.id !== best.id)];
      activeCandidateIndex = 0;
      activeSourceRef.current = best;
      setSelected(best);
      setQuality(best.quality || 'Unknown');
      void start(best);
    };

    const start = async (source: StreamSource, audioRetry = 0) => {
      const thisAttempt = ++attemptId;
      audioVerifiedRef.current = false;
      pendingAudioPlayRef.current = null;
      let failureHandled = false;
      const handleFailure = (reason: string) => {
        if (failureHandled || closed || thisAttempt !== attemptId) return;
        failureHandled = true;
        void tryNextSource(reason, thisAttempt);
      };
      try {
        video.pause();
        video.removeAttribute('src');
        video.replaceChildren();
        video.preload = 'auto';
        video.defaultMuted = false;
        video.volume = volume;
        video.defaultMuted = false;
        video.muted = false;

        const useProxy = Boolean(source.proxyUrl && requiresProxyForHeaders(source));
        const playbackSource = useProxy ? { ...source, url: source.proxyUrl! } : source;

        activeVideoErrorHandler = () => {
          const mediaError = video.error;
          const detail = mediaError
            ? `MediaError ${mediaError.code}: ${mediaError.message || 'The browser rejected this media source'}`
            : 'The browser rejected this media source';
          handleFailure(detail);
        };
        video.addEventListener('error', activeVideoErrorHandler);

        if (isHls(source) || isDash(source)) {
          const player = await loadWithShaka(video, playbackSource, (message, fatal = true) => {
            if (!fatal) return;
            const headerHint = hasHeadersThatNeedProxy(source) && !source.proxyUrl
              ? ' The MSA supplied request-header requirements but no proxy URL; browser restrictions may block this source.'
              : '';
            handleFailure('Stream playback error: ' + message + headerHint);
          });
          if (closed || thisAttempt !== attemptId) {
            await player.destroy();
            return;
          }
          shakaRef.current = player;
        } else {
          // Progressive MP4/M4V, WebM and best-effort MKV use native playback.
          // Native video cannot attach request headers, so use an MSA proxy
          // whenever one was supplied for a source that declares headers.
          video.src = playbackSource.url;
          video.load();
        }

        const playWhenReady = async (audioRetry = 0) => {
          if (closed || thisAttempt !== attemptId) return;
          try {
            enableNativeAudioTrack(video);
            const bufferedAhead = await waitForBufferedAhead(video, mobileStartupBufferTarget(), 20000, () => closed || thisAttempt !== attemptId);
            if (closed || thisAttempt !== attemptId) return;
            if (bufferedAhead < 2.5 && !video.ended && activeCandidateIndex + 1 < candidateQueue.length) {
              handleFailure('The source could not build enough startup buffer. Trying a lower-bitrate source.');
              return;
            }
            await video.play();
            const hasAudio = await waitForDecodedAudio(video, () => {
              try {
                return Boolean(shakaRef.current?.getVariantTracks().some(track =>
                  track.active && track.audioId !== null && track.audioId !== undefined
                ));
              } catch { return false; }
            });
            if (closed || thisAttempt !== attemptId) return;
            if (!hasAudio || video.muted || video.volume <= 0) {
              video.pause();
              audioVerifiedRef.current = false;
              setPlaying(false);
              if (audioRetry < 1) {
                setBusy(true);
                setAutoplayBlocked(false);
                await clearActivePlayback();
                if (!closed && thisAttempt === attemptId) void start(source, audioRetry + 1);
              } else {
                handleFailure('No usable audio track was detected after reloading this source.');
              }
              return;
            }
            audioVerifiedRef.current = true;
            pendingAudioPlayRef.current = null;
            setAutoplayBlocked(false);
            if (audioProfile !== 'studio') ensureDspEngaged(audioProfile);
            setPlaying(true);
            setBusy(false);
            setError('');
          } catch (reason) {
            if (!closed) {
              const name = reason instanceof DOMException ? reason.name : '';
              if (name === 'NotAllowedError') {
                // Defer success until a user gesture starts playback and the
                // same audio verification succeeds.
                pendingAudioPlayRef.current = async () => {
                  await playWhenReady(audioRetry);
                };
                setBusy(false);
                setPlaying(false);
                setAutoplayBlocked(true);
              } else {
                const headerHint = hasHeadersThatNeedProxy(source) && !source.proxyUrl
                  ? ' The source declares request headers, but no proxy URL was supplied; this browser may be unable to send those headers.'
                  : '';
                handleFailure('Playback could not start: ' + (reason instanceof Error ? reason.message : String(reason)) + headerHint);
              }
            }
          }
        };
        if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
          await playWhenReady(audioRetry);
        } else {
          video.addEventListener('canplay', () => { void playWhenReady(audioRetry); }, { once: true });
        }
      } catch (reason) {
        if (closed) return;
        const headerHint = hasHeadersThatNeedProxy(source) && !source.proxyUrl
          ? ' The source declares request headers, but no proxy URL was supplied; browser restrictions may prevent playback.'
          : '';
        handleFailure('The selected source could not be loaded: ' + (reason instanceof Error ? reason.message : String(reason)) + headerHint);
      }
    };

    const scheduleAdaptiveDownshift = () => {
      if (adaptiveWaitTimer !== null) window.clearTimeout(adaptiveWaitTimer);
      adaptiveWaitTimer = window.setTimeout(() => {
        adaptiveWaitTimer = null;
        if (closed || manualSwitchRef.current || !video || video.paused) return;
        if (Date.now() - lastAdaptiveSwitchAt < 9000) return;
        const current = activeSourceRef.current || selected;
        const currentRank = qualityRank(current?.quality || current?.advertisedQuality);
        if (!current || !currentRank) return;
        // Rebuffering always permits a one-tier step down. A network estimate
        // can trigger the same behavior when the active source exceeds capacity.
        const lower = sourceList.filter(source => isSupportedTestFormat(source) &&
          qualityRank(source.quality || source.advertisedQuality) > 0 &&
          qualityRank(source.quality || source.advertisedQuality) < currentRank);
        if (!lower.length) return;
        lower.sort((a, b) =>
          Number(isEnglishCode(b.languageCode || b.language)) - Number(isEnglishCode(a.languageCode || a.language)) ||
          qualityRank(b.quality || b.advertisedQuality) - qualityRank(a.quality || a.advertisedQuality));
        const next = lower[0];
        lastAdaptiveSwitchAt = Date.now();
        activeCandidateIndex = Math.max(0, candidateQueue.findIndex(source => source.id === next.id));
        showSourceNotice(`Network is struggling. Switching from ${current.quality || 'current quality'} to ${next.quality || 'a lower quality'} to keep playback smooth.`);
        void selectSource(next);
      }, 3200);
    };

    const onWaiting = () => scheduleAdaptiveDownshift();
    const onPlayingStable = () => {
      if (adaptiveWaitTimer !== null) {
        window.clearTimeout(adaptiveWaitTimer);
        adaptiveWaitTimer = null;
      }
    };
    const connection = (navigator as Navigator & { connection?: EventTarget }).connection;
    const onConnectionChange = () => {
      const cap = estimatedNetworkQualityCap();
      const current = activeSourceRef.current || selected;
      if (cap && current && qualityRank(current.quality || current.advertisedQuality) > cap) {
        scheduleAdaptiveDownshift();
      }
    };
    video.addEventListener('waiting', onWaiting);
    video.addEventListener('stalled', onWaiting);
    video.addEventListener('playing', onPlayingStable);
    connection?.addEventListener('change', onConnectionChange);

    try {
      socket = openMediaSourceStream(api, {
        tmdbId,
        mediaType,
        ...(mediaType === 'tv' ? { season, episode } : {}),
      });
      socket.onmessage = event => {
        if (closed || selectedOnce) return;
        let message: any;
        try { message = JSON.parse(String(event.data)); } catch { return; }
        if (message.type === 'resolver_result' && message.result) {
          const normalized = normalizeResolverResult(
            message.result,
            String(message.provider || 'msa'),
            Number(message.sequence || sourceList.length + 1),
            api
          );
          sourceList = [...sourceList, ...normalized.streams];
          setSources(sourceList);
          const supported = sourceList.filter(isSupportedTestFormat);
          setReturnedSourceCount(sourceList.length);
          setSourceCount(supported.length);
          const counts = ['HLS', 'DASH', 'MP4', 'M4V', 'WebM', 'MKV'].map(format =>
            `${format} ${sourceList.filter(source => formatName(source) === format).length}`
          );
          const headerSources = sourceList.filter(source => Object.keys(source.headers || {}).length > 0).length;
          const proxySources = sourceList.filter(source => Boolean(source.proxyUrl)).length;
          setSourceSummary([...counts, `Headers ${headerSources}`, `Proxy URLs ${proxySources}`].join(' · '));
        }
        // The six-second collection timer selects the best source, even if
        // the MSA sends its completion event earlier.
      };
      // Keep the complete six-second collection window even if the MSA
      // signals completion or closes early, so late high-quality sources count.
      socket.onerror = () => {};
      socket.onclose = () => {};
      // Collect for at most six seconds, then immediately try the highest
      // quality supported source received so far.
      collectionTimer = window.setTimeout(chooseBest, 6000);
    } catch {
      setBusy(false);
      setError('Could not connect to the Media Source Aggregator.');
    }

    return () => {
      closed = true;
      window.clearTimeout(collectionTimer);
      if (adaptiveWaitTimer !== null) window.clearTimeout(adaptiveWaitTimer);
      video.removeEventListener('waiting', onWaiting);
      video.removeEventListener('stalled', onWaiting);
      video.removeEventListener('playing', onPlayingStable);
      connection?.removeEventListener('change', onConnectionChange);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
      if (activeVideoErrorHandler) video.removeEventListener('error', activeVideoErrorHandler);
      const player = shakaRef.current;
      shakaRef.current = null;
      if (player) void player.destroy();
    };
  // The test intentionally uses a single fixed source-selection window.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tmdbId, mediaType, season, episode, api]);

  useEffect(() => {
    const onRemoteKey = (event: KeyboardEvent) => {
      if (busy) {
        const exitButton = document.querySelector<HTMLButtonElement>('.loading-exit');
        if (exitButton) {
          if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(event.key)) {
            event.preventDefault(); event.stopImmediatePropagation(); exitButton.focus(); return;
          }
          if (event.key === 'Enter' || event.key === 'NumpadEnter' || event.key === 'Select' || event.key === 'OK' || event.keyCode === 23 || event.keyCode === 66) {
            event.preventDefault(); event.stopImmediatePropagation(); exitButton.click(); return;
          }
        }
      }
      const target = event.target as HTMLElement | null;
      const typing = target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
      const unavailableWarning = document.querySelector<HTMLElement>('.center-state.error');
      if (unavailableWarning?.querySelector('.unavailable-actions')) {
        const actions = Array.from(unavailableWarning.querySelectorAll<HTMLButtonElement>('.unavailable-actions button:not(:disabled)'));
        if (actions.length) {
          const activeIndex = actions.indexOf(document.activeElement as HTMLButtonElement);
          if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab'].includes(event.key)) {
            event.preventDefault();
            event.stopImmediatePropagation();
            const nextIndex = activeIndex < 0 ? 0
              : event.key === 'Tab' ? (event.shiftKey ? (activeIndex - 1 + actions.length) % actions.length : (activeIndex + 1) % actions.length)
              : (activeIndex + 1) % actions.length;
            actions[nextIndex].focus();
            return;
          }
          // Keep remote OK/Select handling limited to the two warning actions.
          if (event.key === 'Enter' || event.key === 'NumpadEnter' || event.key === 'Select' || event.key === 'OK' || event.keyCode === 23 || event.keyCode === 66) {
            if (activeIndex < 0) {
              event.preventDefault();
              event.stopImmediatePropagation();
              actions[0].focus();
            }
            return;
          }
        }
      }
      if (['Escape', 'Backspace', 'BrowserBack'].includes(event.key)) {
        if (activeDockMenu) { event.preventDefault(); setActiveDockMenu(null); return; }
        if (overlayMounted) { event.preventDefault(); setOverlayMounted(false); setControlsVisible(true); return; }
        event.preventDefault(); exit(); return;
      }
      if (typing || !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(event.key)) return;
      const root = document.querySelector('.player-shell');
      if (!root) return;
      const candidates = Array.from(root.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"], input[type="range"]'))
        .filter(el => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
      if (!candidates.length) return;
      const current = document.activeElement as HTMLElement | null;
      const origin = current && candidates.includes(current) ? current : candidates[0];
      const a = origin.getBoundingClientRect();
      const ax = a.left + a.width / 2, ay = a.top + a.height / 2;
      const direction = event.key;
      const ranked = candidates.filter(el => el !== origin).map(el => {
        const r = el.getBoundingClientRect(), dx = r.left + r.width / 2 - ax, dy = r.top + r.height / 2 - ay;
        const primary = direction === 'ArrowRight' ? dx : direction === 'ArrowLeft' ? -dx : direction === 'ArrowDown' ? dy : -dy;
        const cross = direction === 'ArrowRight' || direction === 'ArrowLeft' ? Math.abs(dy) : Math.abs(dx);
        return { el, primary, score: primary > 0 ? primary + cross * 1.8 : Infinity };
      }).filter(item => Number.isFinite(item.score)).sort((x, y) => x.score - y.score);
      if (ranked.length) { event.preventDefault(); ranked[0].el.focus(); }
    };
    window.addEventListener('keydown', onRemoteKey, true);
    return () => window.removeEventListener('keydown', onRemoteKey, true);
  }, [activeDockMenu, overlayMounted, busy]);

  useEffect(() => {
    if (!busy) return;
    const frame = window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.loading-exit')?.focus({ preventScroll: true }));
    return () => window.cancelAnimationFrame(frame);
  }, [busy]);

  useEffect(() => {
    if (!error.endsWith('is not yet available on Lumina')) return;
    const focusRetry = () => document.querySelector<HTMLButtonElement>('.unavailable-actions .unavailable-retry')?.focus();
    const frame = window.requestAnimationFrame(focusRetry);
    return () => window.cancelAnimationFrame(frame);
  }, [error]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    if (volume <= 0 && !video.paused) {
      video.pause();
      setPlaying(false);
      setError('Playback paused because the player volume is muted. Increase the volume before resuming.');
    }
  }, [volume]);

  const exit = () => {
    // The host platform listens for fullscreenchange to close the player.
    // Exit fullscreen first, then send the explicit close signal as a fallback.
    try {
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    } catch { /* the parent host may own the fullscreen element */ }
    window.parent.postMessage({ type: 'LUMINA_PLAYER_EXIT' }, parentOrigin);
    window.dispatchEvent(new CustomEvent('lumina-player-exit'));
  };
  const toggle = () => handlePlayPause();
  const fmt = (value: number) => Number.isFinite(value)
    ? Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0')
    : '0:00';


  useEffect(() => {
    const onPlaybackKeys = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      const typing = tag === 'input' || tag === 'textarea' || tag === 'select' || target?.isContentEditable;
      if (typing) return;
      const active = document.activeElement as HTMLElement | null;
      const focusedControl = Boolean(active && active !== document.body && active !== document.documentElement &&
        (active.matches('button, a, [role="button"], [tabindex="0"]')));
      const isOk = ['Enter', 'NumpadEnter', 'Select', 'OK'].includes(event.key) || event.keyCode === 23 || event.keyCode === 66;
      const isSpace = event.code === 'Space' || event.key === ' ';
      const isPlayPause = event.key === 'MediaPlayPause';
      if (isPlayPause) {
        event.preventDefault();
        handlePlayPause();
        return;
      }
      if (isSpace) {
        if (focusedControl && active?.matches('button, [role="button"]')) return;
        event.preventDefault();
        handlePlayPause();
        return;
      }
      if (isOk) {
        const remoteOk = ['Select', 'OK'].includes(event.key) || event.keyCode === 23 || event.keyCode === 66;
        if (focusedControl && remoteOk) {
          event.preventDefault();
          active?.click();
          return;
        }
        if (!focusedControl) {
          event.preventDefault();
          if (overlayMounted) {
            const resume = document.querySelector<HTMLButtonElement>('.paused-overlay .paused-primary');
            if (resume) { resume.focus(); resume.click(); }
            else handlePlayPause();
          } else handlePlayPause();
        }
      }
    };
    window.addEventListener('keydown', onPlaybackKeys, true);
    return () => window.removeEventListener('keydown', onPlaybackKeys, true);
  }, [overlayMounted]);

  const handlePlayPause = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) {
      if (volume <= 0) {
        setError('Increase the player volume before starting playback.');
        return;
      }
      setOverlayMounted(false);
      video.defaultMuted = false;
      video.muted = false;
      setError('');
      if (pendingAudioPlayRef.current) {
        void pendingAudioPlayRef.current();
        return;
      }
      if (!audioVerifiedRef.current) {
        setError('Audio has not been verified for this source. Please wait for Lumina to retry it.');
        return;
      }
      void video.play().catch(reason => setError('Playback could not be started: ' + (reason instanceof Error ? reason.message : String(reason))));
    } else { video.pause(); setOverlayMounted(true); }
  };
  const handleEpisodeSelection = (item: { season_number: number; episode_number: number }) => {
    const url = new URL(window.location.href);
    if (url.pathname.split('/').filter(Boolean).length >= 4) url.pathname = `/tv/${tmdbId}/${item.season_number}/${item.episode_number}`;
    else {
      url.searchParams.set('type', 'tv'); url.searchParams.set('id', tmdbId);
      url.searchParams.set('season', String(item.season_number)); url.searchParams.set('episode', String(item.episode_number));
    }
    window.location.assign(url.toString());
  };
  return (
    <main className="player-shell" style={{ '--accent': accentCss } as CSSProperties & { '--accent': string }} onPointerDown={() => { if (videoRef.current) { videoRef.current.defaultMuted = false; videoRef.current.muted = false; } void dspRef.current?.resume(); }} onPointerMove={revealControls}>
      <video ref={videoRef} className="video video-active" playsInline autoPlay preload="auto"
        onPlaying={event => {
          event.currentTarget.defaultMuted = false;
          event.currentTarget.muted = false;
          if (!audioVerifiedRef.current) return;
          setPlaying(true); setError(''); setAutoplayBlocked(false); setOverlayMounted(false);
          // Resume a previously suspended audio context whenever playback
          // returns to the foreground; native mobile playback remains intact.
          void dspRef.current?.resume();
          const currentVideo = event.currentTarget;
          if ('requestVideoFrameCallback' in currentVideo) {
            let settled = false;
            const timer = window.setTimeout(() => { if (!settled) { settled = true; setBusy(false); } }, 1500);
            (currentVideo as HTMLVideoElement & { requestVideoFrameCallback: (cb: () => void) => number })
              .requestVideoFrameCallback(() => { if (!settled) { settled = true; window.clearTimeout(timer); setBusy(false); } });
          } else setBusy(false);
        }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={event => setClock(event.currentTarget.currentTime || 0)}
        onDurationChange={event => setDuration(event.currentTarget.duration || 0)}
        onEnded={() => { setPlaying(false); if (mediaType === 'tv' && nextEpisode) { setNextSeconds(15); setNextVisible(true); } }}
        onClick={handlePlayPause}
      />
      <div className={playing && !controlsVisible && !nextVisible ? 'shade shade-clear' : 'shade'} />
      {!playing && !overlayMounted && !error && !busy && (
        <div className="preplay">
          {meta.poster && <img className="poster" src={meta.poster} alt="" />}
          <div className="preplay-copy">
            <span className="eyebrow">{mediaType === 'tv' ? `SEASON ${season} · EPISODE ${episode}` : 'NOW PLAYING'}</span>
            <h1>{tmdbTitle || title}{mediaType === 'tv' && meta.episodeTitle && <small>{meta.episodeTitle}</small>}</h1>
            <p>{mediaType === 'tv' ? meta.episodeOverview || meta.overview : meta.overview || 'Your entertainment is getting ready.'}</p>
          </div>
        </div>
      )}
      {overlayMounted && !playing && !busy && !error && (
        <div className="paused-overlay">
          <PausedExperience type={mediaType} title={tmdbTitle || title} platform={brand} year={meta.year} genre={meta.genre} rating={meta.rating}
            seasons={meta.numberOfSeasons} totalEpisodes={meta.numberOfEpisodes} overview={meta.overview} cast={meta.cast}
            poster={meta.poster} tmdbId={tmdbId} season={season} episode={episode} tmdbToken={tmdbToken}
            sources={sources} subtitles={subtitles} activeSource={activeSourceIndex} activeSubtitle={-1}
            quality={quality} playbackResolution={quality} hlsLevels={[]} watchlistAvailable={false}
            watchlistState="idle" onWatchlist={() => {}} onResume={handlePlayPause}
            onQuality={value => { const id = value.startsWith('source:') ? value.slice(7) : ''; const target = sources.find(item => item.id === id); if (target) void selectSource(target); }}
            onLanguage={code => { const target = sources.find(item => (item.languageCode || item.language).toLowerCase().startsWith(code.toLowerCase())); if (target) void selectSource(target); }}
            onSubtitle={() => {}} onEpisode={handleEpisodeSelection}
          />
        </div>
      )}
      {!busy && !error && controlsVisible && (
        <header className="topbar"><div className="brand"><span className={brand === 'Disney' ? 'brand-mark disney-mark' : 'brand-mark'}>{brandMark}</span>{brand}</div><div className="media-title">{tmdbTitle || title}</div></header>
      )}
      {busy && <div className="loading-experience" style={meta.backdrop ? { backgroundImage: 'linear-gradient(90deg,rgba(0,0,0,.94),rgba(0,0,0,.72)),url("' + meta.backdrop + '")' } : undefined}>
        {meta.poster && <img className="loading-poster" src={meta.poster} alt="" />}
        <div className="loading-copy"><span className="eyebrow">{mediaType === 'tv' ? 'NOW PLAYING · SEASON ' + season + ' EPISODE ' + episode : 'NOW PLAYING'}</span>
          <h1>{tmdbTitle || title}{mediaType === 'tv' && meta.episodeTitle ? <small>{meta.episodeTitle}</small> : null}</h1>
          <p>{mediaType === 'tv' ? meta.episodeOverview || meta.overview : meta.overview}</p>
          <div className="loading-meta">{[meta.year, meta.genre, meta.rating ? '★ ' + meta.rating : ''].filter(Boolean).join(' · ')}</div>
          <div className="loading-status"><LoaderCircle className="spin" size={24} /><span>Preparing your experience</span></div>
          <small>{returnedSourceCount} source(s) received · {sourceCount} supported</small>
          <small>{sourceSummary}</small><button className="loading-exit" onClick={exit}><LogOut size={17} /> Exit</button>
        </div></div>}
      {error && !busy && <div className="center-state error">
        <span>{error}</span>
        {error.endsWith('is not yet available on Lumina') ? (
          <div className="unavailable-actions">
            <button className="unavailable-retry" onClick={() => window.location.reload()}>Try Again</button>
            <button className="loading-exit" onClick={exit}><LogOut size={17} /> Exit</button>
          </div>
        ) : <button className="loading-exit" onClick={exit}><LogOut size={17} /> Exit</button>}
      </div>}
      {autoplayBlocked && !busy && !error && <div className="center-state"><span>The source is ready. Press Play to begin.</span><button className="loading-exit" onClick={handlePlayPause}><Play size={17} /> Play</button></div>}
      {sourceNotice && <div className="source-fallback-notice" role="status" aria-live="polite">{sourceNotice}</div>}
      {nextVisible && nextEpisode && <button className="next-episode" onClick={advanceEpisode}><span>Next Episode</span><small>S{nextEpisode.season} · E{nextEpisode.episode} · {nextSeconds}s</small><i style={{ width: ((15 - nextSeconds) / 15) * 100 + '%' }} /></button>}
      {!busy && activeDockMenu === 'audioMode' && (
        <div className="menu audio-mode-menu" role="dialog" aria-label="Audio Mode">
          <h3>Audio Mode</h3>
          <div className="language-list">
            {AUDIO_PROFILES.map(profile => {
              const activeProfile = audioProfile === profile.id;
              return <button key={profile.id} type="button" className={activeProfile ? 'selected' : ''} onClick={() => selectAudioProfile(profile.id)}>
                <span className="dock-menu-copy"><strong>{profile.label}</strong><small>{profile.description}</small></span>
                {activeProfile && <Check size={16} />}
              </button>;
            })}
          </div>
          {dspStatus === 'native-fallback' && <p className="dock-menu-note">{isMobilePlayback() ? 'Native mobile audio is active for reliability. Mobile browsers can suspend enhanced audio processing, so Lumina keeps the original audio route to prevent silence.' : 'Native browser audio is active. Audio enhancement effects may be unavailable for this source or device.'}</p>}
          <p className="dock-menu-note">Enhancement modes process decoded audio. Studio Pass-Through adds no EQ or effects, but bit-perfect encoded bitstream passthrough cannot be guaranteed in browser playback.</p>
        </div>
      )}
      {!busy && <div className={'control-dock ' + (controlsVisible || activeDockMenu ? 'visible' : '')}>
        <div className="timeline"><span>{fmt(clock)}</span><input aria-label="Seek" type="range" min="0" max={duration || 100} value={Math.min(clock, duration || 100)} onChange={event => { if (videoRef.current) videoRef.current.currentTime = Number(event.target.value); }} /><span>{fmt(duration)}</span></div>
        <div className="control-row">
          <div className="control-group">
            <button aria-label={playing ? 'Pause' : 'Play'} onClick={handlePlayPause}>{playing ? <Pause /> : <Play />}</button>
            <button aria-label="Volume down" onClick={() => setVolume(value => Math.max(0, +(value - 0.1).toFixed(2)))}><VolumeX /></button>
            <button aria-label="Volume up" onClick={() => setVolume(value => Math.min(1, +(value + 0.1).toFixed(2)))}><Volume2 /></button>
          </div>
          <div className="control-group"><span className="audio-mode-badge">{selected ? formatQualityLabel(qualityRank(quality)) + ' · ' + formatName(selected) : ''}</span>
            <button aria-label="Audio mode" aria-expanded={activeDockMenu === 'audioMode'} className="audio-mode-trigger" onClick={() => setActiveDockMenu(value => value === 'audioMode' ? null : 'audioMode')}><SlidersHorizontal /></button>
            <button aria-label="Exit player" onClick={exit}><LogOut /></button>
          </div>
        </div>
      </div>}
    </main>
  );
}
