import { useEffect, useRef, useState } from 'react';
import { LoaderCircle, LogOut, Pause, Play, Volume2, VolumeX } from 'lucide-react';
import { openMediaSourceStream } from './lib/api';
import { normalizeResolverResult } from './lib/normalize';
import { loadWithShaka, isDashSource } from './lib/shakaPlayback';
import { qualityRank, formatQualityLabel } from './lib/quality';
import type { StreamSource } from './types';

const query = new URLSearchParams(window.location.search);
const parts = window.location.pathname.split('/').filter(Boolean);
const mediaType: 'movie' | 'tv' = parts[0] === 'tv' || query.get('type') === 'tv' ? 'tv' : 'movie';
const tmdbId = parts[1] || query.get('id') || '';
const season = Number(parts[2] || query.get('season') || 1);
const episode = Number(parts[3] || query.get('episode') || 1);
const api = (query.get('api') || import.meta.env.VITE_SOURCE_API_URL || 'https://media-source-aggregator-1.onrender.com').replace(/\/+$/, '');
const title = query.get('title') || 'Lumina Player';
const parentOrigin = import.meta.env.VITE_PARENT_SITE_URL?.replace(/\/+$/, '') || '*';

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

    const tryNextSource = async (reason: string, failedAttempt: number) => {
      if (closed || failedAttempt !== attemptId) return;
      const nextIndex = activeCandidateIndex + 1;
      if (nextIndex >= candidateQueue.length) {
        setBusy(false);
        setError(`All ${candidateQueue.length} available source(s) failed. Last error: ${reason}`);
        return;
      }
      activeCandidateIndex = nextIndex;
      const next = candidateQueue[nextIndex];
      setBusy(true);
      setError('');
      setAutoplayBlocked(false);
      setSelected(next);
      setQuality(next.quality || 'Unknown');
      await clearActivePlayback();
      if (closed || failedAttempt !== attemptId) return;
      setError(`Previous source failed. Trying the next best source (${nextIndex + 1} of ${candidateQueue.length})…`);
      void start(next);
    };

    const chooseBest = () => {
      if (closed || selectedOnce) return;
      const candidates = [...new Map(sourceList
        .filter(isSupportedTestFormat)
        .sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality))
        .map(source => [`${source.url}| ${source.proxyUrl || ''}`, source])).values()];
      candidateQueue = candidates;
      if (!candidates.length) {
        selectedOnce = true;
        setBusy(false);
        setError(sourceList.length === 0
          ? 'The MSA returned no usable source URLs within the 6-second source window.'
          : `The MSA returned ${sourceList.length} source(s), but none used a supported format. Supported formats: HLS, DASH, MP4, M4V, WebM and MKV. Reported types: ${[...new Set(sourceList.map(source => source.mimeType || source.sourceType || 'unknown'))].join(', ')}.`);
        return;
      }
      selectedOnce = true;
      activeCandidateIndex = 0;
      const best = candidates[0];
      setSelected(best);
      setQuality(best.quality || 'Unknown');
      void start(best);
    };

    const start = async (source: StreamSource) => {
      const thisAttempt = ++attemptId;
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
        video.volume = volume;
        video.muted = false;

        const useProxy = Boolean(source.proxyUrl && requiresProxyForHeaders(source));
        const playbackSource = useProxy ? { ...source, url: source.proxyUrl! } : source;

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

        activeVideoErrorHandler = () => {
          const mediaError = video.error;
          const detail = mediaError
            ? `MediaError ${mediaError.code}: ${mediaError.message || 'The browser rejected this media source'}`
            : 'The browser rejected this media source';
          handleFailure(detail);
        };
        video.addEventListener('error', activeVideoErrorHandler);

        const playWhenReady = async () => {
          if (closed) return;
          try {
            await video.play();
            if (!closed) setAutoplayBlocked(false);
          } catch (reason) {
            if (!closed) {
              setBusy(false);
              const name = reason instanceof DOMException ? reason.name : '';
              if (name === 'NotAllowedError') {
                setAutoplayBlocked(true);
                setError('');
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
          await playWhenReady();
        } else {
          video.addEventListener('canplay', () => { void playWhenReady(); }, { once: true });
        }
      } catch (reason) {
        if (closed) return;
        const headerHint = hasHeadersThatNeedProxy(source) && !source.proxyUrl
          ? ' The source declares request headers, but no proxy URL was supplied; browser restrictions may prevent playback.'
          : '';
        handleFailure('The selected source could not be loaded: ' + (reason instanceof Error ? reason.message : String(reason)) + headerHint);
      }
    };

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
        if (message.type === 'complete') chooseBest();
      };
      socket.onerror = () => {
        if (!selectedOnce) {
          window.clearTimeout(collectionTimer);
          chooseBest();
        }
      };
      socket.onclose = () => {
        if (!selectedOnce) chooseBest();
      };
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
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
  }, [volume]);

  const exit = () => {
    window.parent.postMessage({ type: 'LUMINA_PLAYER_EXIT' }, parentOrigin);
    window.dispatchEvent(new CustomEvent('lumina-player-exit'));
  };
  const toggle = () => {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().then(() => { setAutoplayBlocked(false); setError(''); }).catch(reason => setError('Playback could not be started: ' + (reason instanceof Error ? reason.message : String(reason))));
    else video.pause();
  };
  const fmt = (value: number) => Number.isFinite(value)
    ? Math.floor(value / 60) + ':' + String(Math.floor(value % 60)).padStart(2, '0')
    : '0:00';

  return (
    <main className="player-shell" onPointerMove={() => setControls(true)}>
      <video
        ref={videoRef}
        className="video video-active"
        playsInline
        autoPlay
        preload="auto"
        onPlaying={() => { setBusy(false); setPlaying(true); setError(''); }}
        onPause={() => setPlaying(false)}
        onTimeUpdate={event => setClock(event.currentTarget.currentTime || 0)}
        onDurationChange={event => setDuration(event.currentTarget.duration || 0)}
        onClick={toggle}
      />
      {!busy && !error && controls && <header className="topbar"><div className="brand">LUMINA</div><div className="media-title">{title}</div></header>}
      {busy && <div className="center-state loading-state"><LoaderCircle className="spin" size={38} /><span>Finding the best available source…</span><small>{returnedSourceCount} source(s) received · {sourceCount} supported · 6-second selection window</small><small>{sourceSummary}</small><button className="loading-exit" onClick={exit}><LogOut size={17} /> Exit</button></div>}
      {error && !busy && <div className="center-state error"><span>{error}</span><button className="loading-exit" onClick={exit}><LogOut size={17} /> Exit</button></div>}
      {autoplayBlocked && !busy && !error && <div className="center-state"><span>The source is ready. Press Play to begin.</span><button className="loading-exit" onClick={toggle}><Play size={17} /> Play</button></div>}
      {!busy && !error && <div className={'control-dock ' + (controls ? 'visible' : '')}>
        <div className="timeline"><span>{fmt(clock)}</span><input aria-label="Seek" type="range" min="0" max={duration || 100} value={Math.min(clock, duration || 100)} onChange={event => { if (videoRef.current) videoRef.current.currentTime = Number(event.target.value); }} /><span>{fmt(duration)}</span></div>
        <div className="control-row"><div className="control-group">
          <button aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>{playing ? <Pause /> : <Play />}</button>
          <button aria-label="Volume down" onClick={() => setVolume(value => Math.max(0, value - 0.1))}><VolumeX /></button>
          <button aria-label="Volume up" onClick={() => setVolume(value => Math.min(1, value + 0.1))}><Volume2 /></button>
        </div><div className="control-group"><span className="audio-mode-badge">{selected ? formatQualityLabel(qualityRank(quality)) + ' · ' + formatName(selected) : ''}</span><button aria-label="Exit player" onClick={exit}><LogOut /></button></div></div>
      </div>}
    </main>
  );
}
