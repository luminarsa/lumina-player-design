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
function isSupportedTestFormat(source: StreamSource) {
  return isHls(source) || isMkv(source) || isDashSource(source.url, source.mimeType, source.sourceType);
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

    const chooseBest = () => {
      if (closed || selectedOnce) return;
      const candidates = sourceList
        .filter(isSupportedTestFormat)
        .sort((a, b) => qualityRank(b.quality) - qualityRank(a.quality));
      if (!candidates.length) {
        selectedOnce = true;
        setBusy(false);
        setError('No HLS, DASH or MKV sources were returned within the 6-second source window.');
        return;
      }
      selectedOnce = true;
      const best = candidates[0];
      setSelected(best);
      setQuality(best.quality || 'Unknown');
      void start(best);
    };

    const start = async (source: StreamSource) => {
      try {
        video.pause();
        video.removeAttribute('src');
        video.replaceChildren();
        video.preload = 'auto';
        video.volume = volume;
        video.muted = false;

        if (isHls(source) || isDashSource(source.url, source.mimeType, source.sourceType)) {
          const player = await loadWithShaka(video, source, message => {
            if (!closed) {
              setBusy(false);
              setError('Stream playback error: ' + message);
            }
          });
          if (closed) {
            await player.destroy();
            return;
          }
          shakaRef.current = player;
        } else {
          // MKV is deliberately sent to the browser's native media pipeline.
          // Actual support depends on the browser, OS and codecs in the file.
          video.src = source.url;
          video.load();
        }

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
                setError('Playback could not start: ' + (reason instanceof Error ? reason.message : String(reason)));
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
        setBusy(false);
        setError('The selected source could not be loaded: ' + (reason instanceof Error ? reason.message : String(reason)));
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
          setSourceCount(sourceList.filter(isSupportedTestFormat).length);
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
      // quality HLS/MKV source received so far.
      collectionTimer = window.setTimeout(chooseBest, 6000);
    } catch {
      setBusy(false);
      setError('Could not connect to the Media Source Aggregator.');
    }

    return () => {
      closed = true;
      window.clearTimeout(collectionTimer);
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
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
      {busy && <div className="center-state loading-state"><LoaderCircle className="spin" size={38} /><span>Finding the best available source…</span><small>{sourceCount} HLS/DASH/MKV sources found · 6-second selection window</small><button className="loading-exit" onClick={exit}><LogOut size={17} /> Exit</button></div>}
      {error && !busy && <div className="center-state error"><span>{error}</span><button className="loading-exit" onClick={exit}><LogOut size={17} /> Exit</button></div>}
      {autoplayBlocked && !busy && !error && <div className="center-state"><span>The source is ready. Press Play to begin.</span><button className="loading-exit" onClick={toggle}><Play size={17} /> Play</button></div>}
      {!busy && !error && <div className={'control-dock ' + (controls ? 'visible' : '')}>
        <div className="timeline"><span>{fmt(clock)}</span><input aria-label="Seek" type="range" min="0" max={duration || 100} value={Math.min(clock, duration || 100)} onChange={event => { if (videoRef.current) videoRef.current.currentTime = Number(event.target.value); }} /><span>{fmt(duration)}</span></div>
        <div className="control-row"><div className="control-group">
          <button aria-label={playing ? 'Pause' : 'Play'} onClick={toggle}>{playing ? <Pause /> : <Play />}</button>
          <button aria-label="Volume down" onClick={() => setVolume(value => Math.max(0, value - 0.1))}><VolumeX /></button>
          <button aria-label="Volume up" onClick={() => setVolume(value => Math.min(1, value + 0.1))}><Volume2 /></button>
        </div><div className="control-group"><span className="audio-mode-badge">{selected ? formatQualityLabel(qualityRank(quality)) + ' · ' + (isHls(selected) ? 'HLS' : isDashSource(selected.url, selected.mimeType, selected.sourceType) ? 'DASH' : 'MKV') : ''}</span><button aria-label="Exit player" onClick={exit}><LogOut /></button></div></div>
      </div>}
    </main>
  );
}
