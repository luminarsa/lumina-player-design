import { useEffect, useMemo, useRef, useState, type CSSProperties, type UIEvent } from 'react';
import { createPortal } from 'react-dom';
import { Play, Languages, ListVideo, BookmarkPlus, Check, ChevronLeft, Tv, X, Volume2, Captions } from 'lucide-react';
import type { StreamSource, SubtitleTrack } from './types';

type Episode = { id: number; episode_number: number; name: string; overview: string; still_path: string | null; season_number: number };
type Panel = 'details' | 'episodes' | 'settings';
type Props = {
  type: 'movie' | 'tv'; title: string; platform: string; year: string; genre: string;
  rating: string; seasons?: number; totalEpisodes?: number; overview: string; cast: string[];
  poster?: string; tmdbId: string; season: number; episode: number; tmdbToken: string;
  sources: StreamSource[]; subtitles: SubtitleTrack[]; activeSource: number;
  quality: string; playbackResolution: string; hlsLevels: { height: number; index: number }[]; watchlistAvailable: boolean;
  watchlistState: 'idle' | 'adding' | 'added' | 'error'; onWatchlist: () => void;
  onResume: () => void; onQuality: (value: string) => void; onLanguage: (code: string) => void;
  onSubtitle: (index: number) => void; onEpisode: (episode: Episode) => void;
};
const IMAGE = 'https://image.tmdb.org/t/p/w500';
export default function PausedExperience(p: Props) {
  const [panel, setPanel] = useState<Panel>('details');
  const [tab, setTab] = useState<'quality' | 'language'>('quality');
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [season, setSeason] = useState(p.season);
  const [wheelFocus, setWheelFocus] = useState(0);
  const portalHostRef = useRef<HTMLDivElement>(null);
  const [focusPortal, setFocusPortal] = useState<{ node: HTMLElement; top: number; left: number; width: number; height: number } | null>(null);
  const syncFocusPortal = (item: HTMLElement | null) => {
    if (!item) { setFocusPortal(null); return; }
    const r = item.getBoundingClientRect();
    const clone = item.cloneNode(true) as HTMLElement;
    clone.removeAttribute('data-wheel-index'); clone.removeAttribute('data-wheel-focused');
    clone.style.transform = 'none'; clone.style.opacity = '1'; clone.style.filter = 'none'; clone.style.width = '100%'; clone.style.height = '100%'; clone.style.maxHeight = 'none'; clone.style.zIndex = '1';
    setFocusPortal({ node: clone, top: r.top, left: r.left, width: r.width, height: r.height });
  };
  const wheelTransform = (index: number): CSSProperties => {
    const offset = index - wheelFocus;
    const distance = Math.min(Math.abs(offset), 4);
    const scale = offset === 0 ? 1.17 : Math.max(.76, 1 - distance * .085);
    const opacity = offset === 0 ? 1 : Math.max(.22, .78 - distance * .16);
    const rotate = Math.max(-26, Math.min(26, offset * -8));
    const depth = offset === 0 ? 34 : -distance * 16;
    return { transform: `perspective(900px) rotateX(${rotate}deg) translateZ(${depth}px) scale(${scale})`, opacity, filter: `saturate(${offset === 0 ? 1 : Math.max(.22, .72 - distance * .16)}) brightness(${offset === 0 ? 1.08 : Math.max(.48, .88 - distance * .12)})` };
  };
  const counterRotate = (index: number): CSSProperties => ({ transform: `rotateX(${Math.max(-26, Math.min(26, (index - wheelFocus) * 8))}deg)` });
  const handleWheelScroll = (event: UIEvent<HTMLDivElement>) => {
    const container = event.currentTarget;
    const center = container.getBoundingClientRect().top + container.clientHeight / 2;
    const items = Array.from(container.querySelectorAll<HTMLElement>('[data-wheel-index]'));
    if (!items.length) return;
    const nearest = items.reduce((best, item) => Math.abs(item.getBoundingClientRect().top + item.offsetHeight / 2 - center) < Math.abs(best.getBoundingClientRect().top + best.offsetHeight / 2 - center) ? item : best);
    const index = Number(nearest.dataset.wheelIndex);
    if (Number.isFinite(index)) { setWheelFocus(index); syncFocusPortal(nearest); }
  };
  const audioLanguages = useMemo(() => [...new Set(p.sources.flatMap(s => s.availableLanguages?.length ? s.availableLanguages : [s.languageCode || s.language || 'und']).filter(x => x !== 'und'))].sort((a, b) => Number(isEnglish(b)) - Number(isEnglish(a)) || a.localeCompare(b)), [p.sources]);
  const qualityOptions = useMemo(() => {
    const seen = new Set<string>();
    return [
      ...p.sources.map(s => ({ value: 'source:' + s.id, label: s.quality && s.quality !== 'Auto' ? s.quality : s.advertisedQuality || 'Quality unknown', detail: s.title + (s.sourceType ? ' · ' + s.sourceType.toUpperCase() : '') })),
      ...p.hlsLevels.map(l => ({ value: 'hls:' + l.index, label: l.height + 'p', detail: 'Current source' }))
    ].filter(x => { if (seen.has(x.value)) return false; seen.add(x.value); return true; }).sort((a, b) => qualityRank(b.label) - qualityRank(a.label));
  }, [p.sources, p.hlsLevels]);
  useEffect(() => {
    if (panel !== 'episodes' || p.type !== 'tv' || !p.tmdbToken || !p.tmdbId) return;
    const controller = new AbortController();
    setLoadingEpisodes(true);
    fetch(`https://api.themoviedb.org/3/tv/${p.tmdbId}/season/${season}?language=en-US`, {
      headers: { Authorization: 'Bearer ' + p.tmdbToken, accept: 'application/json' }, signal: controller.signal
    }).then(r => r.ok ? r.json() : Promise.reject()).then(d => setEpisodes((d.episodes || []).filter((e: Episode) => e.episode_number > 0)))
      .catch(() => { if (!controller.signal.aborted) setEpisodes([]); })
      .finally(() => { if (!controller.signal.aborted) setLoadingEpisodes(false); });
    return () => controller.abort();
  }, [panel, season, p.tmdbId, p.tmdbToken, p.type]);
  const activeSource = p.sources[p.activeSource];
  const activeLanguage = activeSource?.languageCode || audioLanguages.find(code => code === activeSource?.language || langName(code).toLowerCase() === (activeSource?.language || '').toLowerCase()) || activeSource?.language || '';
  const currentQualityIndex = p.quality === 'Auto' ? 0 : Math.max(0, qualityOptions.findIndex(o => o.value === p.quality || o.value === 'source:' + p.sources[p.activeSource]?.id) + 1);
  const currentLanguageIndex = Math.max(0, audioLanguages.findIndex(code => code === activeLanguage));
  useEffect(() => { if (panel === 'episodes') setWheelFocus(Math.max(0, episodes.findIndex(e => e.episode_number === p.episode && season === p.season))); else if (panel === 'settings') setWheelFocus(tab === 'quality' ? currentQualityIndex : currentLanguageIndex); setFocusPortal(null); }, [panel, tab, season, episodes, currentQualityIndex, currentLanguageIndex]);
  useEffect(() => { if (panel === 'details') return; const timer = window.setTimeout(() => { const wheel = document.querySelector<HTMLElement>('.paused-floating-wheel .vertical-wheel'); const item = wheel?.querySelector<HTMLElement>('[data-wheel-index="' + wheelFocus + '"]'); if (item) { item.scrollIntoView({ block: 'center', behavior: 'auto' }); const target = item.matches('button') ? item : item.querySelector<HTMLElement>('button') || item; target.focus({ preventScroll: true }); syncFocusPortal(item); } }, 0); return () => window.clearTimeout(timer); }, [panel, tab, wheelFocus, episodes]);
  useEffect(() => { if (portalHostRef.current && focusPortal?.node) portalHostRef.current.replaceChildren(focusPortal.node); }, [focusPortal]);
  const closePanel = () => { setFocusPortal(null); setPanel('details'); };
  function langName(code: string) { try { return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code.toUpperCase(); } catch { return code.toUpperCase(); } }
  return <section className="paused-experience" aria-label="Paused playback">
    <div className="paused-details">
      <div className="paused-platform">{p.platform}</div>
      <div className="paused-word">PAUSED</div>
      <h2>{p.title}</h2>
      {p.type === 'tv' && <div className="paused-current-episode">S{p.season} · E{p.episode}</div>}
      <div className="paused-meta">
        {[p.year, p.genre, p.type === 'tv' && p.seasons ? p.seasons + (p.seasons === 1 ? ' Season' : ' Seasons') : '', p.type === 'tv' && p.totalEpisodes ? p.totalEpisodes + ' Episodes' : '', p.rating].filter(Boolean).join('  ·  ')}
      </div>
      <p className="paused-storyline">{p.overview || 'No synopsis is available.'}</p>
      {!!p.cast.length && <div className="paused-cast"><span>STARRING</span>{p.cast.slice(0, 3).join('  ·  ')}</div>}
      <div className="paused-actions">
        <button className="paused-primary" onClick={p.onResume}><Play size={18} fill="currentColor"/> Continue Watching{p.type === 'tv' ? ` (Episode ${p.episode})` : ''}</button>
        <button onClick={() => { setTab('quality'); setPanel('settings'); }}><Languages size={18}/> Language &amp; Quality</button>
        {p.type === 'movie'
          ? p.watchlistAvailable && <button onClick={p.onWatchlist} disabled={p.watchlistState === 'adding'}><BookmarkPlus size={18}/>{p.watchlistState === 'adding' ? 'Adding…' : p.watchlistState === 'added' ? 'Added to Watchlist' : p.watchlistState === 'error' ? 'Retry Watchlist' : 'Add to Watchlist'}</button>
          : <button onClick={() => setPanel('episodes')}><ListVideo size={18}/> Episodes &amp; More</button>}
      </div>
    </div>
    {panel !== 'details' && <div className="paused-menu-rail">
      <div className="paused-subpanel">
        <div className="paused-subpanel-header">
          <button className="paused-back" onClick={closePanel} aria-label="Back to details"><ChevronLeft size={20}/><span>Back</span></button>
          <button className="paused-close" onClick={closePanel} aria-label="Close panel"><X size={19}/></button>
        </div>
        {panel === 'episodes' ? <>
          <div className="paused-panel-title"><Tv size={19}/> Episodes &amp; More</div>
          <label className="season-select">Season <select value={season} onChange={e => setSeason(Number(e.target.value))}>{Array.from({ length: Math.max(1, p.seasons || 1) }, (_, i) => i + 1).map(n => <option key={n} value={n}>Season {n}</option>)}</select></label>
        </> : <>
          <div className="paused-panel-title"><Languages size={19}/> Language &amp; Quality</div>
          <div className="paused-tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'quality'} className={tab === 'quality' ? 'active' : ''} onClick={() => setTab('quality')}>Quality</button>
            <button role="tab" aria-selected={tab === 'language'} className={tab === 'language' ? 'active' : ''} onClick={() => setTab('language')}>Language</button>
          </div>
          {tab === 'quality' && <div className="paused-quality-status">Current playback: {p.playbackResolution || p.sources[p.activeSource]?.quality || 'Detecting resolution…'}</div>}
        </>}
      </div>
      <div className="paused-floating-wheel">
        {panel === 'episodes' ? <div className="vertical-wheel episode-wheel" tabIndex={0} aria-label="Episodes" onScroll={handleWheelScroll}>
          {loadingEpisodes ? <div className="wheel-empty">Loading episodes…</div> : episodes.map((e, index) => <article data-wheel-index={index} data-wheel-focused={wheelFocus === index} style={wheelTransform(index)} className={'episode-wheel-card' + (e.episode_number === p.episode && season === p.season ? ' current' : '')} key={e.id}>
            <button className="episode-image-target" style={counterRotate(index)} onFocus={e => { setWheelFocus(index); syncFocusPortal(e.currentTarget.closest('[data-wheel-index]') as HTMLElement); }} aria-label={'Play episode ' + e.episode_number + ': ' + e.name} onClick={() => p.onEpisode(e)}>
              <img src={e.still_path ? IMAGE + e.still_path : p.poster || ''} alt=""/>
            </button>
            <span className="episode-wheel-copy" style={counterRotate(index)}><strong>{e.episode_number}. {e.name}</strong><small>{e.overview || 'No episode description available.'}</small></span>
            {e.episode_number === p.episode && season === p.season && <Check className="episode-current-check" size={20}/>}
          </article>)}
          {!loadingEpisodes && !episodes.length && <div className="wheel-empty">Episode information is unavailable.</div>}
        </div> : tab === 'quality' ? <div className="vertical-wheel setting-wheel" tabIndex={0} aria-label="Quality options" onScroll={handleWheelScroll}>
          <button data-wheel-index={0} data-wheel-focused={wheelFocus === 0} style={wheelTransform(0)} onFocus={e => { setWheelFocus(0); syncFocusPortal(e.currentTarget.closest('[data-wheel-index]') as HTMLElement); }} className={p.quality === 'Auto' ? 'wheel-option selected' : 'wheel-option'} onClick={() => p.onQuality('Auto')}><span style={counterRotate(0)}><strong>Auto</strong><small>Highest available quality</small></span>{p.quality === 'Auto' && <Check size={18}/>}</button>
          {qualityOptions.map((o, index) => <button key={o.value} data-wheel-index={index + 1} data-wheel-focused={wheelFocus === index + 1} style={wheelTransform(index + 1)} onFocus={e => { setWheelFocus(index + 1); syncFocusPortal(e.currentTarget.closest('[data-wheel-index]') as HTMLElement); }} className={p.quality === o.value ? 'wheel-option selected' : 'wheel-option'} onClick={() => p.onQuality(o.value)}><span style={counterRotate(index + 1)}><strong>{o.label}</strong><small>{o.detail}</small></span>{p.quality === o.value && <Check size={18}/>}</button>)}
          {!qualityOptions.length && <div className="wheel-empty">No quality options reported.</div>}
        </div> : <div className="vertical-wheel setting-wheel" tabIndex={0} aria-label="Language options" onScroll={handleWheelScroll}>
          {audioLanguages.map(code => <button key={code} data-wheel-index={audioLanguages.indexOf(code)} data-wheel-focused={wheelFocus === audioLanguages.indexOf(code)} style={wheelTransform(audioLanguages.indexOf(code))} onFocus={e => { setWheelFocus(audioLanguages.indexOf(code)); syncFocusPortal(e.currentTarget.closest('[data-wheel-index]') as HTMLElement); }} className={activeLanguage === code || langName(code).toLowerCase() === activeLanguage.toLowerCase() ? 'wheel-option selected' : 'wheel-option'} onClick={() => p.onLanguage(code)}><span style={counterRotate(audioLanguages.indexOf(code))}><strong><Volume2 size={15}/> {langName(code)}</strong><small>Audio language</small></span>{(activeLanguage === code || langName(code).toLowerCase() === activeLanguage.toLowerCase()) && <Check size={18}/>}</button>)}
          {p.subtitles.map((s, i) => <button key={s.id} data-wheel-index={audioLanguages.length + i} data-wheel-focused={wheelFocus === audioLanguages.length + i} style={wheelTransform(audioLanguages.length + i)} onFocus={e => { setWheelFocus(audioLanguages.length + i); syncFocusPortal(e.currentTarget.closest('[data-wheel-index]') as HTMLElement); }} className="wheel-option" onClick={() => p.onSubtitle(i)}><span style={counterRotate(audioLanguages.length + i)}><strong><Captions size={15}/> {s.label}</strong><small>Subtitle track</small></span></button>)}
          <button data-wheel-index={audioLanguages.length + p.subtitles.length} data-wheel-focused={wheelFocus === audioLanguages.length + p.subtitles.length} style={wheelTransform(audioLanguages.length + p.subtitles.length)} onFocus={e => { setWheelFocus(audioLanguages.length + p.subtitles.length); syncFocusPortal(e.currentTarget.closest('[data-wheel-index]') as HTMLElement); }} className="wheel-option" onClick={() => p.onSubtitle(-1)}><span style={counterRotate(audioLanguages.length + p.subtitles.length)}><strong>Subtitles off</strong><small>Disable subtitles</small></span></button>
          {!audioLanguages.length && !p.subtitles.length && <div className="wheel-empty">No additional languages available.</div>}
        </div>}
      </div>
    </div>}
  {focusPortal && createPortal(<div ref={portalHostRef} className="wheel-focus-portal" style={{ top: focusPortal.top, left: focusPortal.left, width: focusPortal.width, height: focusPortal.height }} />, document.body)}
  </section>;
}
function isEnglish(value: string) { return value.toLowerCase() === 'en' || value.toLowerCase().startsWith('en-') || value.toLowerCase() === 'english'; }
function qualityRank(label: string) {
  const text = label.toLowerCase();
  if (text.includes('8k') || text.includes('4320p')) return 4320;
  if (text.includes('4k') || text.includes('2160p') || text.includes('uhd')) return 2160;
  if (text.includes('1440p') || text.includes('2k')) return 1440;
  const match = text.match(/(\d{3,4})\s*p/);
  return match ? Number(match[1]) : -1;
}
