import { useEffect, useMemo, useRef, useState, type CSSProperties, type UIEvent } from 'react';
import { Play, Languages, ListVideo, BookmarkPlus, Check, ChevronLeft, X, Volume2, Captions } from 'lucide-react';
import type { StreamSource, SubtitleTrack } from './types';

type Episode = {
  id: number;
  episode_number: number;
  name: string;
  overview: string;
  still_path: string | null;
  season_number: number;
  runtime?: number | null;
};

type Panel = 'details' | 'episodes' | 'settings';

type Props = {
  type: 'movie' | 'tv';
  title: string;
  platform: string;
  year: string;
  genre: string;
  rating: string;
  seasons?: number;
  totalEpisodes?: number;
  overview: string;
  cast: string[];
  poster?: string;
  tmdbId: string;
  season: number;
  episode: number;
  tmdbToken: string;
  sources: StreamSource[];
  subtitles: SubtitleTrack[];
  activeSource: number;
  activeSubtitle?: number;
  quality: string;
  playbackResolution: string;
  hlsLevels: { height: number; index: number }[];
  watchlistAvailable: boolean;
  watchlistState: 'idle' | 'adding' | 'added' | 'error';
  onWatchlist: () => void;
  onResume: () => void;
  onQuality: (value: string) => void;
  onLanguage: (code: string) => void;
  onSubtitle: (index: number) => void;
  onEpisode: (episode: Episode) => void;
};

const IMAGE = 'https://image.tmdb.org/t/p/w500';

export default function PausedExperience(p: Props) {
  const [panel, setPanel] = useState<Panel>('details');
  const [tab, setTab] = useState<'quality' | 'language'>('quality');
  const [episodes, setEpisodes] = useState<Episode[]>([]);
  const [loadingEpisodes, setLoadingEpisodes] = useState(false);
  const [season, setSeason] = useState(p.season);
  const [wheelFocus, setWheelFocus] = useState(0);

  const experienceRef = useRef<HTMLElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrollRafRef = useRef<number | null>(null);
  const programmaticScrollRef = useRef(false);
  const programmaticTimerRef = useRef<number | null>(null);

  const markProgrammaticScroll = (durationMs = 260) => {
    programmaticScrollRef.current = true;
    if (programmaticTimerRef.current !== null) {
      window.clearTimeout(programmaticTimerRef.current);
    }
    programmaticTimerRef.current = window.setTimeout(() => {
      programmaticScrollRef.current = false;
      programmaticTimerRef.current = null;
    }, durationMs);
  };

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
      if (programmaticTimerRef.current !== null) window.clearTimeout(programmaticTimerRef.current);
    };
  }, []);

  const audioLanguages = useMemo(
    () =>
      [
        ...new Set(
          p.sources
            .flatMap(s =>
              s.availableLanguages?.length
                ? s.availableLanguages
                : [s.languageCode || normalizeLanguage(s.language) || 'und']
            )
            .filter(x => x !== 'und')
        ),
      ].sort((a, b) => Number(isEnglish(b)) - Number(isEnglish(a)) || a.localeCompare(b)),
    [p.sources]
  );

  const qualityOptions = useMemo(() => {
    const seen = new Set<string>();
    return [
      ...p.sources.map(s => ({
        value: 'source:' + s.id,
        label: s.quality && s.quality !== 'Auto' ? s.quality : s.advertisedQuality || 'Quality unknown',
        detail: s.title + (s.sourceType ? ' · ' + s.sourceType.toUpperCase() : ''),
      })),
      ...p.hlsLevels.map(l => ({
        value: 'hls:' + l.index,
        label: l.height + 'p',
        detail: 'Current source',
      })),
    ]
      .filter(x => {
        if (seen.has(x.value)) return false;
        seen.add(x.value);
        return true;
      })
      .sort((a, b) => qualityRank(b.label) - qualityRank(a.label));
  }, [p.sources, p.hlsLevels]);

  useEffect(() => {
    if (panel !== 'episodes' || p.type !== 'tv' || !p.tmdbToken || !p.tmdbId) return;
    const controller = new AbortController();
    setLoadingEpisodes(true);
    fetch(`https://api.themoviedb.org/3/tv/${p.tmdbId}/season/${season}?language=en-US`, {
      headers: { Authorization: 'Bearer ' + p.tmdbToken, accept: 'application/json' },
      signal: controller.signal,
    })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => setEpisodes((d.episodes || []).filter((e: Episode) => e.episode_number > 0)))
      .catch(() => {
        if (!controller.signal.aborted) setEpisodes([]);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingEpisodes(false);
      });
    return () => controller.abort();
  }, [panel, season, p.tmdbId, p.tmdbToken, p.type]);

  const activeSource = p.sources[p.activeSource];
  const activeLanguage = activeSource?.languageCode || normalizeLanguage(activeSource?.language || '') || '';

  const currentQualityIndex = useMemo(() => {
    if (p.quality?.toLowerCase() === 'auto') return 0;
    const candidates = [
      p.quality,
      p.playbackResolution,
      activeSource?.quality,
      activeSource?.advertisedQuality,
    ].filter(Boolean) as string[];
    let found = qualityOptions.findIndex(o =>
      candidates.some(v => o.value === v || normalizeQuality(o.label) === normalizeQuality(v))
    );
    if (found < 0 && activeSource) found = qualityOptions.findIndex(o => o.value === 'source:' + activeSource.id);
    return found < 0 ? 0 : found + 1;
  }, [p.quality, p.playbackResolution, activeSource, qualityOptions]);

  const currentLanguageIndex = useMemo(() => {
    if (audioLanguages.length > 0) {
      const normalized = normalizeLanguage(activeLanguage);
      const found = audioLanguages.findIndex(code => normalizeLanguage(code) === normalized);
      return found < 0 ? 0 : found;
    }
    if (p.activeSubtitle !== undefined && p.activeSubtitle >= 0 && p.activeSubtitle < p.subtitles.length) {
      return p.activeSubtitle;
    }
    return p.subtitles.length;
  }, [activeLanguage, audioLanguages, p.activeSubtitle, p.subtitles.length]);

  const targetFocusIndex =
    panel === 'episodes'
      ? Math.max(0, episodes.findIndex(e => e.episode_number === p.episode && season === p.season))
      : panel === 'settings'
        ? tab === 'quality'
          ? currentQualityIndex
          : currentLanguageIndex
        : 0;

  // Focus & center the currently active setting / playing episode when opening or switching tabs/seasons
  useEffect(() => {
    if (panel === 'details') return;
    setWheelFocus(targetFocusIndex);
    markProgrammaticScroll(180);
    const frame = window.requestAnimationFrame(() => {
      const container = scrollRef.current;
      const item = container?.querySelector<HTMLElement>(`[data-rail-index="${targetFocusIndex}"]`);
      if (!item) return;
      item.scrollIntoView({ block: 'center', behavior: 'auto' });
      const target = item.matches('button') ? item : item.querySelector<HTMLElement>('button');
      target?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [panel, tab, season, episodes.length, targetFocusIndex]);

  const handleWheelScroll = (event: UIEvent<HTMLDivElement>) => {
    if (programmaticScrollRef.current) return;
    const container = event.currentTarget;
    if (scrollRafRef.current !== null) window.cancelAnimationFrame(scrollRafRef.current);
    scrollRafRef.current = window.requestAnimationFrame(() => {
      const rect = container.getBoundingClientRect();
      const center = rect.top + rect.height / 2;
      const items = Array.from(container.querySelectorAll<HTMLElement>('[data-rail-index]'));
      if (!items.length) return;
      const nearest = items.reduce((best, item) => {
        const bestDist = Math.abs(best.getBoundingClientRect().top + best.offsetHeight / 2 - center);
        const itemDist = Math.abs(item.getBoundingClientRect().top + item.offsetHeight / 2 - center);
        return itemDist < bestDist ? item : best;
      });
      const index = Number(nearest.dataset.railIndex);
      if (Number.isFinite(index)) setWheelFocus(index);
    });
  };

  const handleItemFocus = (index: number, element: HTMLElement) => {
    setWheelFocus(index);
    markProgrammaticScroll(300);
    window.requestAnimationFrame(() => {
      element.scrollIntoView({ block: 'center', behavior: 'smooth' });
    });
  };

  const getWheelStyle = (index: number, compact = false): CSSProperties => {
    const offset = index - wheelFocus;
    const distance = Math.abs(offset);
    const clamped = Math.min(distance, 3.5);
    const scale = offset === 0 ? (compact ? 1.03 : 1.055) : Math.max(0.84, 1 - clamped * 0.055);
    const opacity = offset === 0 ? 1 : Math.max(0.28, 0.78 - clamped * 0.16);
    const rotate = Math.max(-12, Math.min(12, offset * -4));
    const depth = offset === 0 ? 18 : -clamped * 12;
    return {
      transform: `perspective(1000px) rotateX(${rotate}deg) translateZ(${depth}px) scale(${scale})`,
      opacity,
      filter: offset === 0 ? 'brightness(1.06)' : `saturate(${Math.max(0.45, 0.9 - clamped * 0.14)}) brightness(${Math.max(0.62, 0.94 - clamped * 0.1)})`,
    };
  };

  const closePanel = () => setPanel('details');

  function langName(code: string) {
    try {
      return new Intl.DisplayNames(['en'], { type: 'language' }).of(code) || code.toUpperCase();
    } catch {
      return code.toUpperCase();
    }
  }

  return (
    <section ref={experienceRef} className="paused-experience" aria-label="Paused playback">
      <div className="paused-details">
        <div className="paused-platform">{p.platform}</div>
        <div className="paused-word">PAUSED</div>
        <h2>{p.title}</h2>
        {p.type === 'tv' && <div className="paused-current-episode">S{p.season} · E{p.episode}</div>}
        <div className="paused-meta">
          {[
            p.year,
            p.genre,
            p.type === 'tv' && p.seasons ? p.seasons + (p.seasons === 1 ? ' Season' : ' Seasons') : '',
            p.type === 'tv' && p.totalEpisodes ? p.totalEpisodes + ' Episodes' : '',
            p.rating,
          ]
            .filter(Boolean)
            .join('  ·  ')}
        </div>
        <p className="paused-storyline">{p.overview || 'No synopsis is available.'}</p>
        {!!p.cast.length && (
          <div className="paused-cast">
            <span>STARRING</span>
            {p.cast.slice(0, 3).join('  ·  ')}
          </div>
        )}
        <div className="paused-actions">
          <button className="paused-primary" onClick={p.onResume}>
            <Play size={18} fill="currentColor" /> Continue Watching{p.type === 'tv' ? ` (Episode ${p.episode})` : ''}
          </button>
          <button
            onClick={() => {
              setTab('quality');
              setPanel('settings');
            }}
          >
            <Languages size={18} /> Language &amp; Quality
          </button>
          {p.type === 'movie'
            ? p.watchlistAvailable && (
                <button onClick={p.onWatchlist} disabled={p.watchlistState === 'adding'}>
                  <BookmarkPlus size={18} />
                  {p.watchlistState === 'adding'
                    ? 'Adding…'
                    : p.watchlistState === 'added'
                      ? 'Added to Watchlist'
                      : p.watchlistState === 'error'
                        ? 'Retry Watchlist'
                        : 'Add to Watchlist'}
                </button>
              )
            : (
                <button
                  onClick={() => {
                    setSeason(p.season);
                    setEpisodes([]);
                    setPanel('episodes');
                  }}
                >
                  <ListVideo size={18} /> Episodes &amp; More
                </button>
              )}
        </div>
      </div>

      {panel !== 'details' && (
        <aside className="paused-menu-rail" aria-label={panel === 'episodes' ? 'Episodes' : 'Language and Quality'}>
          <div className="paused-rail-header">
            <div className="paused-rail-top">
              <div className="paused-rail-heading">
                <h3 className="paused-rail-title">{panel === 'episodes' ? 'Episodes' : 'Language & Quality'}</h3>
                {panel === 'episodes' && (
                  <label className="paused-season-picker">
                    <select
                      aria-label="Season"
                      value={season}
                      onChange={e => setSeason(Number(e.target.value))}
                    >
                      {Array.from({ length: Math.max(1, p.seasons || 1) }, (_, i) => i + 1).map(n => (
                        <option key={n} value={n}>
                          Season {n}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </div>
              <div className="paused-rail-controls">
                <button className="paused-rail-icon" onClick={closePanel} aria-label="Back to details">
                  <ChevronLeft size={18} />
                  <span>Back</span>
                </button>
                <button className="paused-rail-icon paused-rail-close" onClick={closePanel} aria-label="Close panel">
                  <X size={18} />
                </button>
              </div>
            </div>

            {panel === 'settings' && (
              <>
                <div className="paused-rail-tabs" role="tablist">
                  <button
                    role="tab"
                    aria-selected={tab === 'quality'}
                    className={tab === 'quality' ? 'active' : ''}
                    onClick={() => setTab('quality')}
                  >
                    Quality
                  </button>
                  <button
                    role="tab"
                    aria-selected={tab === 'language'}
                    className={tab === 'language' ? 'active' : ''}
                    onClick={() => setTab('language')}
                  >
                    Language &amp; Subtitles
                  </button>
                </div>
                {tab === 'quality' && (
                  <div className="paused-rail-status">
                    Current playback · {p.playbackResolution || p.sources[p.activeSource]?.quality || 'Detecting resolution…'}
                  </div>
                )}
              </>
            )}
          </div>

          <div
            ref={scrollRef}
            className="paused-rail-scroll"
            tabIndex={0}
            onScroll={handleWheelScroll}
            aria-label={panel === 'episodes' ? 'Episodes list' : tab === 'quality' ? 'Quality options' : 'Language options'}
          >
            {panel === 'episodes' ? (
              <div className="episode-list">
                {loadingEpisodes ? (
                  <div className="rail-empty">Loading episodes…</div>
                ) : (
                  episodes.map((e, index) => {
                    const isCurrent = e.episode_number === p.episode && season === p.season;
                    const isTarget = wheelFocus === index;
                    const thumbSrc = e.still_path ? IMAGE + e.still_path : p.poster || '';
                    return (
                      <button
                        key={e.id}
                        type="button"
                        data-rail-index={index}
                        data-wheel-focused={isTarget}
                        style={getWheelStyle(index)}
                        className={'episode-row' + (isCurrent ? ' current' : '') + (isTarget ? ' is-target' : '')}
                        aria-label={`Play Episode ${e.episode_number}: ${e.name}`}
                        onFocus={ev => handleItemFocus(index, ev.currentTarget)}
                        onPointerEnter={ev => {
                          if (ev.pointerType !== 'touch') setWheelFocus(index);
                        }}
                        onClick={() => p.onEpisode(e)}
                      >
                        <span className="episode-thumb">
                          {thumbSrc ? (
                            <img src={thumbSrc} alt="" referrerPolicy="no-referrer" />
                          ) : (
                            <span className="episode-thumb-fallback" aria-hidden="true" />
                          )}
                          <span className="episode-thumb-scrim" aria-hidden="true" />
                          <span className="episode-thumb-label">Episode {e.episode_number}</span>
                          {isCurrent && (
                            <span className="episode-thumb-current" aria-label="Currently playing">
                              <Check size={14} strokeWidth={2.6} />
                            </span>
                          )}
                        </span>
                        <span className="episode-row-copy">
                          <strong>{e.name || `Episode ${e.episode_number}`}</strong>
                          <span className="episode-row-desc">
                            {e.overview || 'No episode description available.'}
                          </span>
                          {typeof e.runtime === 'number' && e.runtime > 0 && (
                            <span className="episode-row-meta">({e.runtime}m)</span>
                          )}
                        </span>
                      </button>
                    );
                  })
                )}
                {!loadingEpisodes && !episodes.length && (
                  <div className="rail-empty">Episode information is unavailable.</div>
                )}
              </div>
            ) : tab === 'quality' ? (
              <div className="setting-list">
                <button
                  type="button"
                  data-rail-index={0}
                  data-wheel-focused={wheelFocus === 0}
                  style={getWheelStyle(0, true)}
                  className={'setting-row' + (p.quality === 'Auto' ? ' selected' : '') + (wheelFocus === 0 ? ' is-target' : '')}
                  onFocus={ev => handleItemFocus(0, ev.currentTarget)}
                  onPointerEnter={ev => {
                    if (ev.pointerType !== 'touch') setWheelFocus(0);
                  }}
                  onClick={() => p.onQuality('Auto')}
                >
                  <span className="setting-row-main">
                    <strong>Auto</strong>
                    <small>Highest available quality</small>
                  </span>
                  <span className="setting-row-end">
                    {p.quality === 'Auto' && <Check size={18} />}
                  </span>
                </button>
                {qualityOptions.map((o, index) => {
                  const itemIndex = index + 1;
                  const selected = p.quality === o.value;
                  const isTarget = wheelFocus === itemIndex;
                  return (
                    <button
                      type="button"
                      key={o.value}
                      data-rail-index={itemIndex}
                      data-wheel-focused={isTarget}
                      style={getWheelStyle(itemIndex, true)}
                      className={'setting-row' + (selected ? ' selected' : '') + (isTarget ? ' is-target' : '')}
                      onFocus={ev => handleItemFocus(itemIndex, ev.currentTarget)}
                      onPointerEnter={ev => {
                        if (ev.pointerType !== 'touch') setWheelFocus(itemIndex);
                      }}
                      onClick={() => p.onQuality(o.value)}
                    >
                      <span className="setting-row-main">
                        <strong>{o.label}</strong>
                        <small>{o.detail}</small>
                      </span>
                      <span className="setting-row-end">
                        {selected && <Check size={18} />}
                      </span>
                    </button>
                  );
                })}
                {!qualityOptions.length && <div className="rail-empty">No quality options reported.</div>}
              </div>
            ) : (
              <div className="setting-list">
                {!!audioLanguages.length && <div className="setting-group-label">Audio</div>}
                {audioLanguages.map((code, index) => {
                  const selected = normalizeLanguage(activeLanguage) === normalizeLanguage(code);
                  const isTarget = wheelFocus === index;
                  return (
                    <button
                      type="button"
                      key={code}
                      data-rail-index={index}
                      data-wheel-focused={isTarget}
                      style={getWheelStyle(index, true)}
                      className={'setting-row' + (selected ? ' selected' : '') + (isTarget ? ' is-target' : '')}
                      onFocus={ev => handleItemFocus(index, ev.currentTarget)}
                      onPointerEnter={ev => {
                        if (ev.pointerType !== 'touch') setWheelFocus(index);
                      }}
                      onClick={() => p.onLanguage(code)}
                    >
                      <span className="setting-row-main">
                        <strong>
                          <Volume2 size={16} /> {langName(code)}
                        </strong>
                        <small>Audio language</small>
                      </span>
                      <span className="setting-row-end">
                        {selected && <Check size={18} />}
                      </span>
                    </button>
                  );
                })}

                <div className="setting-group-label">Subtitles</div>
                {p.subtitles.map((s, i) => {
                  const itemIndex = audioLanguages.length + i;
                  const selected = p.activeSubtitle === i;
                  const isTarget = wheelFocus === itemIndex;
                  return (
                    <button
                      type="button"
                      key={s.id}
                      data-rail-index={itemIndex}
                      data-wheel-focused={isTarget}
                      style={getWheelStyle(itemIndex, true)}
                      className={'setting-row' + (selected ? ' selected' : '') + (isTarget ? ' is-target' : '')}
                      onFocus={ev => handleItemFocus(itemIndex, ev.currentTarget)}
                      onPointerEnter={ev => {
                        if (ev.pointerType !== 'touch') setWheelFocus(itemIndex);
                      }}
                      onClick={() => p.onSubtitle(i)}
                    >
                      <span className="setting-row-main">
                        <strong>
                          <Captions size={16} /> {s.label}
                        </strong>
                        <small>Subtitle track</small>
                      </span>
                      <span className="setting-row-end">
                        {selected && <Check size={18} />}
                      </span>
                    </button>
                  );
                })}
                {(() => {
                  const offIndex = audioLanguages.length + p.subtitles.length;
                  const offSelected = p.activeSubtitle === undefined || p.activeSubtitle < 0;
                  const isTarget = wheelFocus === offIndex;
                  return (
                    <button
                      type="button"
                      data-rail-index={offIndex}
                      data-wheel-focused={isTarget}
                      style={getWheelStyle(offIndex, true)}
                      className={'setting-row' + (offSelected ? ' selected' : '') + (isTarget ? ' is-target' : '')}
                      onFocus={ev => handleItemFocus(offIndex, ev.currentTarget)}
                      onPointerEnter={ev => {
                        if (ev.pointerType !== 'touch') setWheelFocus(offIndex);
                      }}
                      onClick={() => p.onSubtitle(-1)}
                    >
                      <span className="setting-row-main">
                        <strong>Subtitles off</strong>
                        <small>Disable subtitles</small>
                      </span>
                      <span className="setting-row-end">
                        {offSelected && <Check size={18} />}
                      </span>
                    </button>
                  );
                })()}
                {!audioLanguages.length && !p.subtitles.length && (
                  <div className="rail-empty">No additional languages available.</div>
                )}
              </div>
            )}
          </div>
        </aside>
      )}
    </section>
  );
}

function isEnglish(value: string) {
  return ['en', 'eng', 'english'].includes(value.trim().toLowerCase()) || value.trim().toLowerCase().startsWith('en-');
}

function normalizeLanguage(value: string) {
  const v = value.trim().toLowerCase().replace(/_/g, '-');
  if (['en', 'eng', 'english'].includes(v) || v.startsWith('en-')) return 'en';
  if (['es', 'spa', 'spanish'].includes(v)) return 'es';
  if (['fr', 'fra', 'fre', 'french'].includes(v)) return 'fr';
  if (['de', 'deu', 'ger', 'german'].includes(v)) return 'de';
  if (['pt', 'por', 'portuguese'].includes(v)) return 'pt';
  if (['ja', 'jpn', 'japanese'].includes(v)) return 'ja';
  if (['ko', 'kor', 'korean'].includes(v)) return 'ko';
  if (['zh', 'zho', 'chi', 'chinese'].includes(v)) return 'zh';
  return v.split('-')[0];
}

function normalizeQuality(value: string) {
  const v = value.toLowerCase().replace(/\s+/g, '');
  if (/auto/.test(v)) return 'auto';
  if (/8k|4320/.test(v)) return '4320';
  if (/4k|uhd|2160/.test(v)) return '2160';
  if (/2k|1440/.test(v)) return '1440';
  const dimensions = v.match(/\d{3,4}x(\d{3,4})/);
  if (dimensions) return dimensions[1];
  const match = v.match(/(\d{3,4})p?/);
  return match ? match[1] : v;
}

function qualityRank(label: string) {
  const text = label.toLowerCase().replace(/\s+/g, '');
  if (/8k|4320/.test(text)) return 4320;
  if (/4k|uhd|2160/.test(text)) return 2160;
  if (/2k|qhd|1440/.test(text)) return 1440;
  const match = text.match(/(1080|720|576|540|480|360)(?:p)?/);
  return match ? Number(match[1]) : -1;
}
