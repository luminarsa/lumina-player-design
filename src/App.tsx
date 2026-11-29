import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import { Play, Pause, Volume2, VolumeX, Maximize, Minimize, Settings, Subtitles, SkipBack, SkipForward, LoaderCircle, AlertCircle } from 'lucide-react';
import { loadMedia } from './lib/api';
import { normalizePayload } from './lib/normalize';
import type { StreamSource, SubtitleTrack } from './types';

const q = new URLSearchParams(location.search);
const type = q.get('type') === 'tv' ? 'tv' : 'movie';
const id = q.get('id') || '';
const api = q.get('api') || import.meta.env.VITE_SOURCE_API_URL || 'https://media-source-aggregator-1.onrender.com';
const title = q.get('title') || 'Now Playing';

export default function App() {
  const video = useRef<HTMLVideoElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const hls = useRef<Hls | null>(null);
  const [sources, setSources] = useState<StreamSource[]>([]);
  const [subs, setSubs] = useState<SubtitleTrack[]>([]);
  const [active, setActive] = useState(0);
  const [subIndex, setSubIndex] = useState(-1);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [settings, setSettings] = useState(false);
  const [subMenu, setSubMenu] = useState(false);
  const [volume, setVolume] = useState(.4);
  const [speed, setSpeed] = useState(1);
  const [quality, setQuality] = useState(-1);
  const [full, setFull] = useState(false);
  const [clock, setClock] = useState(0);

  useEffect(() => {
    if (!id) { setBusy(false); setError('A TMDB media ID is required.'); return; }
    const controller = new AbortController();
    const request = {
      tmdbId: id,
      mediaType: type,
      ...(type === 'tv' ? { season: Number(q.get('season') || 1), episode: Number(q.get('episode') || 1) } : {}),
      title: q.get('title') || undefined,
      year: q.get('year') || undefined
    } as const;

    loadMedia(api, request, controller.signal)
      .then(raw => {
        const data = normalizePayload(raw, api);
        const ordered = data.streams.sort((a, b) => Number(isEnglish(b)) - Number(isEnglish(a)));
        setSources(ordered);
        setSubs(data.subtitles);
        const english = data.subtitles.findIndex(s => isEnglishLanguage(s.languageCode || s.language));
        setSubIndex(english);
        if (!ordered.length) setError(raw.message || 'The aggregator returned no playable variants.');
      })
      .catch(e => { if (e.name !== 'AbortError') setError(e.message || 'Unable to load sources.'); })
      .finally(() => setBusy(false));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const v = video.current;
    const source = sources[active];
    if (!v || !source) return;
    hls.current?.destroy();
    hls.current = null;
    setBusy(true);
    setError('');

    const onReady = () => { setBusy(false); v.play().catch(() => {}); };
    if (Hls.isSupported() && (/\.m3u8(?:[?#]|$)/i.test(source.url) || source.mimeType?.includes('mpegurl'))) {
      const engine = new Hls({ enableWorker: true, capLevelToPlayerSize: true });
      hls.current = engine;
      engine.loadSource(source.url);
      engine.attachMedia(v);
      engine.on(Hls.Events.MANIFEST_PARSED, onReady);
      engine.on(Hls.Events.ERROR, (_, data) => {
        if (data.fatal) {
          if (source.fallbackUrl && source.url !== source.fallbackUrl) {
            setSources(current => current.map((item, index) => index === active ? { ...item, url: source.fallbackUrl!, fallbackUrl: '' } : item));
          } else {
            setBusy(false);
            setError('This source could not be played. Try another available source.');
          }
        }
      });
    } else {
      v.src = source.url;
      v.onloadedmetadata = onReady;
      v.onerror = () => {
        if (source.fallbackUrl && source.url !== source.fallbackUrl) {
          setSources(current => current.map((item, index) => index === active ? { ...item, url: source.fallbackUrl!, fallbackUrl: '' } : item));
        } else {
          setBusy(false);
          setError('This source could not be played. Try another available source.');
        }
      };
    }
    return () => { hls.current?.destroy(); hls.current = null; };
  }, [active, sources]);

  useEffect(() => {
    if (video.current) { video.current.volume = volume; video.current.playbackRate = speed; }
  }, [volume, speed]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.querySelectorAll('track').forEach(track => track.remove());
    if (subIndex < 0 || !subs[subIndex]) return;
    let objectUrl: string | undefined;
    let stopped = false;
    const selected = subs[subIndex];
    (async () => {
      let src = selected.url;
      if ((selected.format || '').toLowerCase().includes('srt') || /\.srt(?:[?#]|$)/i.test(selected.url)) {
        const response = await fetch(selected.url);
        if (!response.ok) throw new Error('Subtitle request failed');
        const raw = (await response.text()).replace(/^\uFEFF/, '').replace(/\r/g, '');
        const vtt = 'WEBVTT\n\n' + raw.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2').replace(/^\d+\s*$/gm, '');
        objectUrl = URL.createObjectURL(new Blob([vtt], { type: 'text/vtt' }));
        src = objectUrl;
      }
      if (stopped) return;
      const track = document.createElement('track');
      track.kind = 'subtitles';
      track.label = selected.label;
      track.srclang = (selected.languageCode || 'en').slice(0, 2);
      track.src = src;
      track.default = true;
      v.appendChild(track);
      track.track.mode = 'showing';
    })().catch(() => { if (!stopped) setError('Unable to load the selected subtitles.'); });
    return () => { stopped = true; if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [subs, subIndex]);

  const seek = (delta: number) => {
    if (video.current) video.current.currentTime = Math.max(0, Math.min(video.current.duration || Infinity, video.current.currentTime + delta));
  };
  const changeSource = (index: number) => {
    const currentTime = video.current?.currentTime || 0;
    setActive(index);
    window.setTimeout(() => { if (video.current) video.current.currentTime = currentTime; }, 500);
  };
  const changeLanguage = (code: string) => {
    const index = sources.findIndex(source => source.languageCode === code || source.availableLanguages?.includes(code));
    if (index >= 0) changeSource(index);
    const subtitle = subs.findIndex(track => track.languageCode === code);
    setSubIndex(subtitle);
  };
  const toggleFull = async () => {
    if (!host.current) return;
    if (!document.fullscreenElement) { await host.current.requestFullscreen?.(); setFull(true); }
    else { await document.exitFullscreen?.(); setFull(false); }
  };
  const videoElement = video.current;
  const languages = [...new Set(sources.flatMap(source => source.availableLanguages?.length ? source.availableLanguages : [source.languageCode || 'und']))].filter(code => code !== 'und');

  return <main className='player-shell' ref={host}>
    <video ref={video} className='video' playsInline autoPlay onTimeUpdate={() => setClock(video.current?.currentTime || 0)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onClick={() => video.current?.paused ? video.current.play() : video.current?.pause()} />
    <div className='shade' />
    <header className='topbar'><div className='brand'><span className='brand-mark'>L</span>LUMINA</div><div className='media-title'>{title}</div></header>
    {busy && <div className='center-state'><LoaderCircle className='spin' size={38} /><span>Preparing your experience</span></div>}
    {error && <div className='center-state error'><AlertCircle size={34} /><span>{error}</span>{sources.length > 1 && <button onClick={() => changeSource((active + 1) % sources.length)}>Try next source</button>}</div>}
    <div className='controls'>
      <div className='timeline'><span>{time(clock)}</span><input aria-label='Seek' type='range' min='0' max={videoElement?.duration || 100} value={Math.min(clock, videoElement?.duration || 100)} onChange={e => { if (video.current) video.current.currentTime = Number(e.target.value); }} /><span>{time(videoElement?.duration || 0)}</span></div>
      <div className='control-row'>
        <div className='control-group'>
          <button aria-label='Play pause' onClick={() => video.current?.paused ? video.current.play() : video.current?.pause()}>{playing ? <Pause /> : <Play />}</button>
          <button aria-label='Back 10 seconds' onClick={() => seek(-10)}><SkipBack /><small>10</small></button>
          <button aria-label='Forward 10 seconds' onClick={() => seek(10)}><SkipForward /><small>10</small></button>
          <button aria-label='Volume' onClick={() => setVolume(volume === 0 ? .4 : 0)}>{volume === 0 ? <VolumeX /> : <Volume2 />}</button>
          <input className='volume' aria-label='Volume level' type='range' min='0' max='1' step='.05' value={volume} onChange={e => setVolume(Number(e.target.value))} />
        </div>
        <div className='control-group'>
          <button aria-label='Subtitles' onClick={() => setSubMenu(!subMenu)}><Subtitles /></button>
          <button aria-label='Settings' onClick={() => setSettings(!settings)}><Settings /></button>
          <button aria-label='Fullscreen' onClick={() => void toggleFull()}>{full ? <Minimize /> : <Maximize />}</button>
        </div>
      </div>
    </div>
    {settings && <section className='menu'>
      <h3>Playback settings</h3>
      <label>Audio language<select value={sources[active]?.languageCode || ''} onChange={e => changeLanguage(e.target.value)}>{languages.map(code => <option key={code} value={code}>{languageName(code)}</option>)}</select></label>
      <label>Speed<select value={speed} onChange={e => setSpeed(Number(e.target.value))}>{[.5, .75, 1, 1.25, 1.5, 1.75, 2].map(n => <option key={n} value={n}>{n}×</option>)}</select></label>
      <label>Quality<select value={quality} onChange={e => { setQuality(Number(e.target.value)); if (hls.current) hls.current.currentLevel = Number(e.target.value); }}><option value={-1}>Auto</option>{(hls.current?.levels || []).map((level, index) => <option key={index} value={index}>{level.height}p</option>)}</select></label>
      <label>Source<select value={active} onChange={e => changeSource(Number(e.target.value))}>{sources.map((source, index) => <option key={source.id} value={index}>{source.title} · {source.language} · {source.quality}</option>)}</select></label>
    </section>}
    {subMenu && <section className='menu subtitles'><h3>Subtitles</h3><button className={subIndex === -1 ? 'selected' : ''} onClick={() => setSubIndex(-1)}>Off</button>{subs.map((subtitle, index) => <button key={subtitle.id} className={subIndex === index ? 'selected' : ''} onClick={() => setSubIndex(index)}>{subtitle.label} · {subtitle.language}</button>)}{!subs.length && <p>No subtitles available</p>}</section>}
  </main>;
}

function isEnglish(source: StreamSource) {
  return source.languageCode === 'en' || source.availableLanguages?.includes('en') || /english/i.test(source.language);
}
function isEnglishLanguage(value: string) {
  return /^(en|eng|english)$/i.test(value.trim()) || /english/i.test(value);
}
function languageName(code: string) {
  try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code.toUpperCase(); }
  catch { return code.toUpperCase(); }
}
function time(seconds: number) {
  if (!Number.isFinite(seconds)) return '0:00';
  return Math.floor(seconds / 60) + ':' + String(Math.floor(seconds % 60)).padStart(2, '0');
}
