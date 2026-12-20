import { useCallback, useEffect, useRef, useState } from 'react';
import type { CSSProperties, VideoHTMLAttributes } from 'react';
import Hls from 'hls.js';
import {
  Play,
  Pause,
  Volume2,
  VolumeX,
  LoaderCircle,
  LogOut,
  AudioLines,
  SlidersHorizontal,
  Check,
} from 'lucide-react';
import { loadMedia, openMediaSourceStream } from './lib/api';
import {
  detectAudioCapabilities,
  formatChannelLabel,
  normalizeHlsAudioTracks,
  selectOptimalHlsAudioTrack,
  type AudioCapabilities,
  type HlsAudioTrackInfo,
} from './lib/audioCapabilities';
import {
  AUDIO_PROFILES,
  AdaptiveAudioDsp,
  loadSavedAudioProfile,
  saveAudioProfile,
  type AudioProfileId,
} from './lib/audioDsp';
import { isEnglishCode, languageDisplayName, normalizeLanguageCode } from './lib/language';
import { DualDeckPlaybackEngine } from './lib/dualDeckPlayback';
import { isHlsUrl, isMp4Url, normalizePayload, normalizeResolverResult } from './lib/normalize';
import { formatQualityLabel, qualityRank, resolutionRankFromDimensions } from './lib/quality';
import type { StreamSource, SubtitleTrack } from './types';
import { LuminaTelemetry } from './lib/telemetry';
import PausedExperience from './PausedExperience';

const PARENT_ORIGIN = import.meta.env.VITE_PARENT_SITE_URL?.replace(/\/+$/, '') || '*';
const LUMINA_API_BASE_URL = (
  import.meta.env.VITE_LUMINA_API_URL || 'https://unified-streaming-backend.onrender.com'
).replace(/\/+$/, '');

const q = new URLSearchParams(location.search);
const pathParts = location.pathname.split('/').filter(Boolean);
const routeType = pathParts[0] === 'tv' ? 'tv' : pathParts[0] === 'movie' ? 'movie' : null;
const type: 'movie' | 'tv' = (routeType || q.get('type')) === 'tv' ? 'tv' : 'movie';
const initialSeason = Number(pathParts[2] || q.get('season') || 1);
const initialEpisode = Number(pathParts[3] || q.get('episode') || 1);
const requestedId = pathParts.length > 1 ? pathParts[1] : (q.get('id') || '');
const api = q.get('api') || import.meta.env.VITE_SOURCE_API_URL || 'https://media-source-aggregator-1.onrender.com';
const requestedTitle = q.get('title') || 'Now Playing';
const tmdbToken = import.meta.env.VITE_TMDB_API_READ_ACCESS_TOKEN || '';
const TMDB = 'https://api.themoviedb.org/3';
const IMAGE = 'https://image.tmdb.org/t/p/w1280';

type Meta = {
  title: string;
  overview: string;
  poster: string;
  backdrop: string;
  numberOfEpisodes?: number;
  numberOfSeasons?: number;
  episodeTitle?: string;
  episodeOverview?: string;
  year?: string;
  genre?: string;
  rating?: string;
  cast?: string[];
};

function safeDecodeUrl(url: string): string {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
}

// Browsers own these headers and do not allow JavaScript to override them.
// Apply the remaining provider headers to every HLS manifest, playlist and segment request.
const BROWSER_MANAGED_HEADERS = new Set([
  'accept-encoding',
  'access-control-request-headers',
  'access-control-request-method',
  'connection',
  'content-length',
  'cookie',
  'cookie2',
  'host',
  'origin',
  'referer',
  'sec-fetch-dest',
  'sec-fetch-mode',
  'sec-fetch-site',
  'transfer-encoding',
  'user-agent',
]);

function applyHlsRequestHeaders(xhr: XMLHttpRequest, headers?: Record<string, string>) {
  if (!headers) return;
  for (const [rawName, rawValue] of Object.entries(headers)) {
    const name = rawName.trim();
    const lowerName = name.toLowerCase();
    const value = String(rawValue ?? '').trim();
    if (
      !name ||
      !value ||
      BROWSER_MANAGED_HEADERS.has(lowerName) ||
      lowerName.startsWith('proxy-') ||
      lowerName.startsWith('sec-')
    ) continue;
    try {
      xhr.setRequestHeader(name, value);
    } catch {
      // A browser may reject additional forbidden headers; keep other headers usable.
    }
  }
}


function isSrtSubtitle(track: SubtitleTrack): boolean {
  if ((track.format || '').toLowerCase().includes('srt')) return true;
  if (/\.srt(?:[?#&]|$)/i.test(track.url)) return true;
  if (/\.srt(?:[?#&]|$)/i.test(safeDecodeUrl(track.url))) return true;
  return false;
}

function convertSrtToVtt(raw: string): string {
  const clean = raw.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const converted = clean
    .replace(/^\s*\d+\s*$/gm, '')
    .replace(/(\d{1,2}:\d{2}:\d{2}),(\d{3})/g, (_, time, ms) => {
      const padded = time.length === 7 ? '0' + time : time;
      return `${padded}.${ms}`;
    });
  return 'WEBVTT\n\n' + converted.trim() + '\n';
}

function findBestSubtitleIndex(subtitles: SubtitleTrack[], languageCode: string): number {
  const target = normalizeLanguageCode(languageCode);
  if (target === 'und') return -1;
  return subtitles.findIndex(
    s => normalizeLanguageCode(s.languageCode || s.language) === target
  );
}

function sourceMatchesLanguage(source: StreamSource, languageCode: string): boolean {
  const target = normalizeLanguageCode(languageCode);
  if (target === 'und') return false;
  if (normalizeLanguageCode(source.languageCode || source.language) === target) return true;
  return (source.availableLanguages || []).some(l => normalizeLanguageCode(l) === target);
}

export default function App() {
  const [resolvedId, setResolvedId] = useState(/^\d+$/.test(requestedId) ? requestedId : '');
  const [embedAuth, setEmbedAuth] = useState<{ token: string; platformId: string | null }>({
    token: '',
    platformId: null,
  });
  const id = resolvedId;

  const video = useRef<HTMLVideoElement | null>(null);
  const videoDeckA = useRef<HTMLVideoElement | null>(null);
  const videoDeckB = useRef<HTMLVideoElement | null>(null);
  const dualDeckRef = useRef<DualDeckPlaybackEngine | null>(null);
  const handoffSourceUrlRef = useRef<string | null>(null);
  const [activeDeckId, setActiveDeckId] = useState<0 | 1>(0);
  const hls = useRef<Hls | null>(null);
  const dspRef = useRef<AdaptiveAudioDsp | null>(null);
  const corsBlockedUrls = useRef<Set<string>>(new Set());
  const audioCapsRef = useRef<AudioCapabilities>({
    ec3: false,
    ac4: false,
    aac51: false,
    opus51: false,
    aac: true,
    opus: true,
    maxChannels: 2,
  });
  const manualHlsAudioTrack = useRef<number | null>(null);

  const failed = useRef<Set<string>>(new Set());
  const failedUrls = useRef<Set<string>>(new Set());
  const downgraded = useRef<Set<string>>(new Set());
  const hasDowngraded = useRef(false);
  const mutedFallback = useRef(false);
  const nextStarted = useRef(false);
  const nextPromptShown = useRef(false);
  const stallCount = useRef(0);
  const sourceSwitchPosition = useRef<number | null>(null);
  const lowBufferSamples = useRef(0);
  const healthyBufferSince = useRef(0);
  const lastAdaptiveSwitch = useRef(0);
  const highestHlsLevel = useRef(-1);
  const qualityModeRef = useRef<'auto' | 'manual'>('auto');
  const activeLanguageRef = useRef<string>('en');
  const manualSourceSelectionPending = useRef(false);
  const upgradeProbeInFlight = useRef(false);
  const sourceHandoffInFlight = useRef(false);
  const backgroundQualitySwitchRef = useRef(false);
  const sourceTransitionPendingRef = useRef(false);
  const transitionSourceRef = useRef<(failedId: string, reason: 'downgrade' | 'error') => void>(() => {});
  const upgradeAttempted = useRef<Set<string>>(new Set());

  const [videoKey, setVideoKey] = useState(0);
  const [currentSeason, setCurrentSeason] = useState(initialSeason);
  const [currentEpisode, setCurrentEpisode] = useState(initialEpisode);
  const [nextEpisode, setNextEpisode] = useState<{ season: number; episode: number; name?: string } | null>(null);
  const [previousEpisode, setPreviousEpisode] = useState<{ season: number; episode: number; name?: string } | null>(null);
  const [nextVisible, setNextVisible] = useState(false);
  const [nextSeconds, setNextSeconds] = useState(15);
  const [sources, setSources] = useState<StreamSource[]>([]);
  const [subs, setSubs] = useState<SubtitleTrack[]>([]);
  const [active, setActive] = useState(0);
  const [subIndex, setSubIndex] = useState(-1);
  const [busy, setBusy] = useState(true);
  const [playing, setPlaying] = useState(false);
  const [started, setStarted] = useState(false);
  const [qualityProbeTick, setQualityProbeTick] = useState(0);
  const playbackStartedRef = useRef(false);
  const [activeDockMenu, setActiveDockMenu] = useState<null | 'sound' | 'audioMode'>(null);
  const [controlsVisible, setControlsVisible] = useState(false);
  const [overlayMounted, setOverlayMounted] = useState(false);

  // Start playback at maximum volume setting
  const [volume, setVolume] = useState(1);
  const [speed] = useState(1);
  const [quality, setQuality] = useState('Auto');
  const [playbackResolution, setPlaybackResolution] = useState('');
  const [audioProfile, setAudioProfile] = useState<AudioProfileId>(() => loadSavedAudioProfile());
  const [dspStatus, setDspStatus] = useState<'pending' | 'active' | 'native-fallback'>('pending');
  const [hlsAudioTracks, setHlsAudioTracks] = useState<HlsAudioTrackInfo[]>([]);
  const [clock, setClock] = useState(0);
  const [duration, setDuration] = useState(0);
  const [slowMessage, setSlowMessage] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [sourceFallbackNotice, setSourceFallbackNotice] = useState('');
  const [meta, setMeta] = useState<Meta>({
    title: requestedTitle,
    overview: '',
    poster: '',
    backdrop: '',
    cast: [],
  });

  const episodeProgress = useRef<Record<string, any>>({});
  const menuTimeout = useRef<number | null>(null);
  const watchlistInFlight = useRef(false);
  const telemetryRef = useRef<LuminaTelemetry | null>(null);
  const lastTelemetryPosition = useRef(0);
  const sourceNoticeTimer = useRef<number | null>(null);

  const [watchlistConfig, setWatchlistConfig] = useState<{
    url: string;
    token: string;
    platformId: string | null;
  } | null>(() => {
    const url = q.get('watchlistUrl') || q.get('watchlist_url') || q.get('addToWatchlistUrl') || '';
    const token = q.get('watchlistToken') || q.get('watchlist_token') || q.get('bearerToken') || q.get('token') || '';
    const platformId = q.get('platformId') || q.get('platform_id') || '';
    return url && token ? { url, token, platformId: platformId || null } : null;
  });
  const [watchlistState, setWatchlistState] = useState<'idle' | 'adding' | 'added' | 'error'>('idle');

  const source = sources[active];
  const brand = q.get('brand') || q.get('logo') || 'LUMINA';
  const brandMark = q.get('mark') || (brand === 'Disney' ? 'D' : brand.slice(0, 1));
  const accentColor = (q.get('color') || 'ffffff').replace('#', '');
  const accentCss = '#' + (/^[0-9a-f]{3,8}$/i.test(accentColor) ? accentColor : 'ffffff');
  const title = meta.title || requestedTitle;
  const summary = type === 'tv' ? meta.episodeOverview || meta.overview : meta.overview;

  // Keep both media elements mounted for the lifetime of the player. The
  // current source engine continues to own the active deck; the dual-deck
  // controller prepares and verifies candidates on the inactive deck.
  useEffect(() => {
    const first = videoDeckA.current;
    const second = videoDeckB.current;
    if (!first || !second) return;
    const engine = new DualDeckPlaybackEngine(first, second, {
      verificationTimeoutMs: 14000,
      stablePlaybackMs: 1200,
      minimumBufferSeconds: 1,
    });
    dualDeckRef.current = engine;
    setActiveDeckId(0);
    video.current = first;
    return () => {
      if (dualDeckRef.current === engine) dualDeckRef.current = null;
      engine.destroy();
    };
  }, [videoKey]);

  // Probe browser/OS audio capabilities once on mount
  useEffect(() => {
    let activeFlag = true;
    void detectAudioCapabilities().then(caps => {
      if (!activeFlag) return;
      audioCapsRef.current = caps;
      if (hls.current?.audioTracks?.length) {
        setHlsAudioTracks(
          normalizeHlsAudioTracks(hls.current.audioTracks, hls.current.audioTrack, caps)
        );
      }
    });
    return () => {
      activeFlag = false;
    };
  }, []);

  // Clean up DSP AudioContext and transient source-fallback notice on unmount
  useEffect(() => {
    return () => {
      dspRef.current?.destroy();
      dspRef.current = null;
      if (sourceNoticeTimer.current !== null) {
        window.clearTimeout(sourceNoticeTimer.current);
        sourceNoticeTimer.current = null;
      }
    };
  }, []);

  // Sync audio profile changes into live DSP graph and persist selection
  useEffect(() => {
    saveAudioProfile(audioProfile);
    if (dspRef.current?.isAttachedTo(video.current)) {
      dspRef.current.setProfile(audioProfile);
    }
  }, [audioProfile]);

  const ensureDspEngaged = useCallback(
    (profileOverride?: AudioProfileId) => {
      const v = video.current;
      const currentUrl = source?.url || '';
      if (!v || !currentUrl) return;
      if (corsBlockedUrls.current.has(currentUrl)) {
        setDspStatus('native-fallback');
        return;
      }
      if (!dspRef.current) {
        dspRef.current = new AdaptiveAudioDsp();
      }
      const targetProfile = profileOverride || audioProfile;
      const attached = dspRef.current.attach(v, targetProfile);
      if (attached) {
        void dspRef.current.resume();
        setDspStatus('active');
      }
    },
    [audioProfile, source?.url]
  );

  useEffect(() => {
    if (errorMessage.endsWith('is not yet available on Lumina.') && type === 'movie' && title && title !== 'Now Playing') {
      setErrorMessage(`${title} is not yet available on Lumina.`);
    }
  }, [title, errorMessage, type]);

  useEffect(() => {
    if (!embedAuth.token || !id || !/^[0-9]+$/.test(id)) {
      telemetryRef.current = null;
      return;
    }
    telemetryRef.current = new LuminaTelemetry({
      baseUrl: LUMINA_API_BASE_URL,
      token: embedAuth.token,
      platformId: embedAuth.platformId,
      tmdbId: Number(id),
      mediaType: type,
    });
    lastTelemetryPosition.current = video.current?.currentTime || 0;
    return () => {
      telemetryRef.current = null;
    };
  }, [embedAuth.token, embedAuth.platformId, id, type]);

  const autoplay = useCallback(async () => {
    const v = video.current;
    if (!v) return;
    v.volume = volume;
    v.muted = false;
    try {
      await v.play();
    } catch {
      mutedFallback.current = true;
      v.muted = true;
      try {
        await v.play();
      } catch {
        // Autoplay may require user interaction
      }
    }
  }, [volume]);

  const unavailableMessage = useCallback(
    () => (type === 'tv' ? `Episode ${currentEpisode} is not yet available on Lumina.` : `${title} is not yet available on Lumina.`),
    [type, currentEpisode, title]
  );

  const handoffToSource = useCallback(
    async (targetIndex: number, expectedSourceId?: string) => {
      const engine = dualDeckRef.current;
      const liveVideo = video.current;
      const target = sources[targetIndex];
      if (!engine || !liveVideo || !target || targetIndex === active || sourceHandoffInFlight.current) return false;
      if (expectedSourceId && sources[active]?.id !== expectedSourceId) return false;

      const livePosition = liveVideo.currentTime || 0;
      const targetLanguage = qualityModeRef.current === 'manual' ? activeLanguageRef.current : 'en';
      const wasPlaying = !liveVideo.paused || playing;
      sourceHandoffInFlight.current = true;
      try {
        // Startup and automatic-upgrade probes share the same standby deck.
        // Let an in-flight probe observe cancellation and release that deck
        // before manual selection or recovery starts its own verification.
        let waitCount = 0;
        while (upgradeProbeInFlight.current && waitCount < 150) {
          await new Promise<void>(resolve => window.setTimeout(resolve, 100));
          waitCount += 1;
        }
        if (upgradeProbeInFlight.current) return false;
        sourceTransitionPendingRef.current = true;
        const probe = await engine.prepareStandby(target, livePosition, targetLanguage);
        if (!probe.playable || video.current !== liveVideo || (expectedSourceId && sources[active]?.id !== expectedSourceId)) {
          engine.clearStandby();
          sourceTransitionPendingRef.current = false;
          return false;
        }

        const promotedVideo = await engine.commitStandby(wasPlaying);
        video.current = promotedVideo;
        hls.current = engine.activeHls;
        liveVideo.onerror = null;
        liveVideo.pause();
        promotedVideo.onerror = () => { void transitionSourceRef.current(target.id, 'error'); };
        if (hls.current) {
          hls.current.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) void transitionSourceRef.current(target.id, 'error');
          });
        }
        handoffSourceUrlRef.current = target.url;
        sourceSwitchPosition.current = null;
        lastAdaptiveSwitch.current = Date.now();
        lowBufferSamples.current = 0;
        healthyBufferSince.current = 0;
        stallCount.current = 0;
        activeLanguageRef.current = targetLanguage;
        setActiveDeckId(engine.activeDeckId);
        setActive(targetIndex);
        setBusy(false);
        setErrorMessage('');
        setStarted(true);
        setPlaying(wasPlaying);
        setDuration(promotedVideo.duration || 0);
        setClock(promotedVideo.currentTime || 0);
        lastTelemetryPosition.current = promotedVideo.currentTime || 0;
        manualHlsAudioTrack.current = null;
        const promotedHls = hls.current;
        highestHlsLevel.current = promotedHls?.levels?.length
          ? promotedHls.levels.reduce((best, level, index, levels) =>
              (level.height || 0) > (levels[best]?.height || 0) ? index : best, 0)
          : -1;
        if (promotedHls?.audioTracks?.length) {
          const optimal = selectOptimalHlsAudioTrack(promotedHls.audioTracks, audioCapsRef.current, targetLanguage);
          if (optimal >= 0) promotedHls.audioTrack = optimal;
          setHlsAudioTracks(normalizeHlsAudioTracks(promotedHls.audioTracks, promotedHls.audioTrack, audioCapsRef.current));
        } else {
          setHlsAudioTracks([]);
        }
        sourceTransitionPendingRef.current = false;
        manualSourceSelectionPending.current = false;
        backgroundQualitySwitchRef.current = false;
        engine.clearStandby();
        return true;
      } catch {
        engine.clearStandby();
        sourceTransitionPendingRef.current = false;
        return false;
      } finally {
        sourceHandoffInFlight.current = false;
      }
    },
    [active, sources, playing]
  );

  const transitionSource = useCallback(
    async (failedId: string, reason: 'downgrade' | 'error') => {
      const current = sources[active];
      const currentRank = qualityRank(current?.quality);
      const targetLang = qualityModeRef.current === 'manual' ? activeLanguageRef.current : 'en';
      if (reason === 'error') failed.current.add(failedId);
      else { downgraded.current.add(failedId); hasDowngraded.current = true; }

      const pool = sources.map((s, i) => ({
        s, i, rank: qualityRank(s.quality),
        sameLang: normalizeLanguageCode(s.languageCode) === targetLang,
        compatibleLang: sourceMatchesLanguage(s, targetLang),
      })).filter(x => x.i !== active && !failed.current.has(x.s.id) && !downgraded.current.has(x.s.id));
      let candidatePool = pool.filter(x => x.compatibleLang);
      if (!candidatePool.length && reason === 'downgrade') {
        candidatePool = pool.filter(x => sourceMatchesLanguage(x.s, current?.languageCode || targetLang));
      }
      if (!candidatePool.length && reason === 'error') candidatePool = pool;
      const ranked = reason === 'downgrade'
        ? candidatePool.filter(x => currentRank > 0 && x.rank > 0 && x.rank < currentRank)
            .sort((a, b) => b.rank - a.rank || Number(b.sameLang) - Number(a.sameLang))
        : [...candidatePool].sort((a, b) => Number(b.sameLang) - Number(a.sameLang) || b.rank - a.rank ||
            Number(isEnglishCode(b.s.languageCode)) - Number(isEnglishCode(a.s.languageCode)));
      const fallbackRanked = reason === 'downgrade' && !ranked.length
        ? candidatePool.filter(x => currentRank <= 0 || x.rank <= currentRank)
            .sort((a, b) => b.rank - a.rank || Number(b.sameLang) - Number(a.sameLang))
        : ranked;
      const candidate = fallbackRanked[0];
      if (!candidate) {
        if (reason === 'error') { setBusy(false); setErrorMessage(unavailableMessage()); }
        return false;
      }

      if (reason === 'error' && manualSourceSelectionPending.current) {
        manualSourceSelectionPending.current = false;
        const failedLabel = current ? (current.serverName + ' ' + current.quality).trim() : 'Selected source';
        const fallbackLabel = (candidate.s.serverName + ' ' + candidate.s.quality).trim();
        setSourceFallbackNotice(failedLabel + ' Failed, fell back to ' + fallbackLabel);
        if (sourceNoticeTimer.current !== null) window.clearTimeout(sourceNoticeTimer.current);
        sourceNoticeTimer.current = window.setTimeout(() => { setSourceFallbackNotice(''); sourceNoticeTimer.current = null; }, 7000);
      }
      lastAdaptiveSwitch.current = Date.now();
      lowBufferSamples.current = 0;
      healthyBufferSince.current = 0;
      stallCount.current = 0;
      const switched = await handoffToSource(candidate.i, current?.id);
      if (switched && qualityModeRef.current === 'manual') { qualityModeRef.current = 'auto'; setQuality('Auto'); }
      if (!switched && reason === 'error') {
        // The failed deck may no longer be usable. Fall back to the legacy active-deck loader
        // only after the verified standby attempt has failed.
        sourceSwitchPosition.current = video.current?.currentTime || 0;
        setBusy(true);
        setActive(candidate.i);
        return true;
      }
      return switched;
    },
    [active, sources, unavailableMessage, handoffToSource]
  );
  transitionSourceRef.current = transitionSource;

  // Discover sources incrementally over the MSA WebSocket. The legacy HTTP
  // catalogue remains a fallback for deployments where WebSockets are unavailable.
  useEffect(() => {
    if (!id) {
      if (!/^tt\d+$/i.test(requestedId) || !tmdbToken) {
        setBusy(false);
        setErrorMessage(
          !requestedId
            ? 'A TMDB or IMDb media ID is required.'
            : 'An IMDb embed requires the TMDB API Read Access Token.'
        );
      }
      return;
    }

    setBusy(true);
    setErrorMessage('');
    setStarted(false);
    playbackStartedRef.current = false;
    sourceTransitionPendingRef.current = false;
    setSources([]);
    setSubs([]);
    setHlsAudioTracks([]);
    setActive(0);
    setSubIndex(-1);
    setQuality('Auto');
    qualityModeRef.current = 'auto';
    activeLanguageRef.current = 'en';
    manualHlsAudioTrack.current = null;
    failed.current.clear();
    failedUrls.current.clear();
    downgraded.current.clear();
    hasDowngraded.current = false;

    const controller = new AbortController();
    let stopped = false;
    let fallbackStarted = false;
    let streamFinished = false;
    let socket: WebSocket | null = null;
    let accumulatedSources: StreamSource[] = [];
    let accumulatedSubtitles: SubtitleTrack[] = [];
    let subtitleSelectionInitialized = false;
    let startupSelectionLocked = false;
    let startupSelectedSourceId: string | null = null;
    let startupSelectionTimer: number | null = null;
    let startupFallbackTimer: number | null = null;

    const startupTier = (value: unknown) => {
      const rank = qualityRank(value);
      if (rank >= 1080 && rank <= 1440) return 0;
      if (rank > 0 && rank < 1080) return 1;
      if (rank > 1440) return 2;
      return 3;
    };
    const orderSources = (items: StreamSource[]) => [...items].sort((a, b) =>
      Number(sourceMatchesLanguage(b, 'en')) - Number(sourceMatchesLanguage(a, 'en')) ||
      startupTier(a.quality) - startupTier(b.quality) ||
      (startupTier(a.quality) === 0
        ? qualityRank(b.quality) - qualityRank(a.quality)
        : startupTier(a.quality) === 1
          ? qualityRank(b.quality) - qualityRank(a.quality)
          : qualityRank(a.quality) - qualityRank(b.quality)) ||
      Number(b.urlKind === 'direct') - Number(a.urlKind === 'direct')
    );

    const lockStartupSelection = () => {
      if (startupSelectionLocked || stopped || !accumulatedSources.length) return;
      startupSelectionLocked = true;
      if (startupSelectionTimer !== null) {
        window.clearTimeout(startupSelectionTimer);
        startupSelectionTimer = null;
      }
      if (startupFallbackTimer !== null) {
        window.clearTimeout(startupFallbackTimer);
        startupFallbackTimer = null;
      }

      const ordered = orderSources(accumulatedSources);
      accumulatedSources = ordered;
      const englishIndex = ordered.findIndex(item => sourceMatchesLanguage(item, 'en'));
      const initialIndex = englishIndex >= 0 ? englishIndex : 0;
      startupSelectedSourceId = ordered[initialIndex]?.id || null;
      activeLanguageRef.current = englishIndex >= 0
        ? 'en'
        : (ordered[initialIndex].languageCode || 'en');
      setSources(ordered);
      setActive(initialIndex);
      setQuality('Auto');
      setBusy(false);
      setErrorMessage('');
    };

    const publishSources = (incoming: StreamSource[]) => {
      if (!incoming.length || stopped) return;
      const known = new Set(accumulatedSources.map(item => item.url + '|' + item.languageCode));
      const addedSources: StreamSource[] = [];
      for (const item of incoming) {
        const key = item.url + '|' + item.languageCode;
        if (!known.has(key)) {
          known.add(key);
          accumulatedSources.push(item);
          addedSources.push(item);
        }
      }

      if (startupSelectionLocked || playbackStartedRef.current || qualityModeRef.current === 'manual') {
        // Once a source has been selected, never replace it just because a later
        // resolver returned a source with a better advertised language or quality.
        // Later candidates remain available for a verified, non-disruptive handoff.
        if (addedSources.length) setSources(prev => [...prev, ...addedSources]);
        return;
      }

      const hasEnglishMiddleGround = accumulatedSources.some(item =>
        sourceMatchesLanguage(item, 'en') &&
        qualityRank(item.quality) >= 1080 &&
        qualityRank(item.quality) <= 1440
      );

      // If the preferred English 1080p-1440p source is already available, use it.
      // Otherwise keep the discovery grace short so the player does not sit idle
      // waiting for the full resolver search to finish.
      if (hasEnglishMiddleGround) {
        lockStartupSelection();
        return;
      }

      if (startupSelectionTimer === null) {
        startupSelectionTimer = window.setTimeout(() => {
          startupSelectionTimer = null;
          lockStartupSelection();
        }, 350);
      }
    };

    const publishSubtitles = (incoming: SubtitleTrack[]) => {
      if (!incoming.length || stopped) return;
      const known = new Set(accumulatedSubtitles.map(item => item.url + '|' + item.languageCode));
      for (const item of incoming) {
        const key = item.url + '|' + item.languageCode;
        if (!known.has(key)) {
          known.add(key);
          accumulatedSubtitles.push(item);
        }
      }
      const ordered = [...accumulatedSubtitles].sort((a, b) =>
        Number(isEnglishCode(b.languageCode)) - Number(isEnglishCode(a.languageCode)) ||
        a.label.localeCompare(b.label)
      );
      setSubs(ordered);
      const enSub = findBestSubtitleIndex(ordered, 'en');
      if (!subtitleSelectionInitialized) {
        subtitleSelectionInitialized = true;
        setSubIndex(enSub >= 0 ? enSub : findBestSubtitleIndex(ordered, activeLanguageRef.current));
      }
    };

    const loadHttpFallback = async () => {
      if (fallbackStarted || stopped || controller.signal.aborted) return;
      fallbackStarted = true;
      let attempt = 0;
      while (!controller.signal.aborted && !stopped) {
        try {
          const raw = await loadMedia(
            api,
            {
              tmdbId: id,
              mediaType: type,
              ...(type === 'tv' ? { season: currentSeason, episode: currentEpisode } : {}),
              title: q.get('title') || undefined,
              year: q.get('year') || undefined,
            },
            controller.signal
          );
          if (controller.signal.aborted || stopped) return;
          const normalized = normalizePayload(raw, api);
          if (!normalized.streams.length && !accumulatedSources.length) {
            setBusy(false);
            setErrorMessage(unavailableMessage());
            return;
          }

          // Merge HTTP results into any WebSocket results received during the
          // fallback request. Never replace a source already selected or playing.
          publishSources(normalized.streams);
          publishSubtitles(normalized.subtitles);
          setErrorMessage('');
          return;
        } catch {
          if (controller.signal.aborted || stopped) return;
          attempt += 1;
          await new Promise<void>(resolve => {
            const timer = window.setTimeout(resolve, Math.min(6000, 1000 * Math.pow(1.6, Math.min(attempt, 4))));
            controller.signal.addEventListener('abort', () => {
              window.clearTimeout(timer);
              resolve();
            }, { once: true });
          });
        }
      }
    };

    try {
      socket = openMediaSourceStream(api, {
        tmdbId: id,
        mediaType: type,
        ...(type === 'tv' ? { season: currentSeason, episode: currentEpisode } : {}),
      });

      socket.onmessage = message => {
        if (stopped) return;
        let event: any;
        try {
          event = JSON.parse(String(message.data));
        } catch {
          return;
        }

        if (event.type === 'resolver_result' && event.result) {
          const normalized = normalizeResolverResult(
            event.result,
            String(event.provider || 'msa'),
            Number(event.sequence || accumulatedSources.length + 1),
            api
          );
          publishSources(normalized.streams);
          publishSubtitles(normalized.subtitles);
        } else if (event.type === 'subtitle_update' && Array.isArray(event.tracks)) {
          const normalized = normalizePayload({ status: 'partial', subtitles: event.tracks }, api);
          publishSubtitles(normalized.subtitles);
        } else if (event.type === 'complete') {
          streamFinished = true;
          if (!accumulatedSources.length) void loadHttpFallback();
        } else if (event.type === 'stream_error') {
          streamFinished = true;
          if (!accumulatedSources.length) void loadHttpFallback();
        }
        // provider_error is deliberately non-fatal: the other providers continue.
      };

      socket.onerror = () => {
        if (!accumulatedSources.length) void loadHttpFallback();
      };
      socket.onclose = () => {
        if (!streamFinished && !accumulatedSources.length) void loadHttpFallback();
      };
    } catch {
      void loadHttpFallback();
    }

    // If the WebSocket is connected but has not produced a playable resolver
    // result promptly, race the legacy catalogue endpoint instead of waiting
    // for the entire provider fan-out to finish.
    startupFallbackTimer = window.setTimeout(() => {
      if (!startupSelectionLocked && !accumulatedSources.length) {
        void loadHttpFallback();
      }
    }, 3000);

    return () => {
      stopped = true;
      if (startupSelectionTimer !== null) window.clearTimeout(startupSelectionTimer);
      if (startupFallbackTimer !== null) window.clearTimeout(startupFallbackTimer);
      controller.abort();
      if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    };
  }, [id, type, currentSeason, currentEpisode, api, unavailableMessage]);

  // Resolve IMDb ID -> TMDB ID
  useEffect(() => {
    if (!tmdbToken || !/^tt\d+$/i.test(requestedId) || id) return;
    const c = new AbortController();
    fetch(`${TMDB}/find/${encodeURIComponent(requestedId)}?external_source=imdb_id`, {
      headers: { Authorization: `Bearer ${tmdbToken}`, accept: 'application/json' },
      signal: c.signal,
    })
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => {
        const found = type === 'movie' ? d.movie_results?.[0]?.id : d.tv_results?.[0]?.id;
        if (found) setResolvedId(String(found));
        else {
          setBusy(false);
          setErrorMessage('We could not match that IMDb ID to a TMDB title.');
        }
      })
      .catch(() => {
        if (!c.signal.aborted) {
          setBusy(false);
          setErrorMessage('We could not look up that IMDb ID on TMDB.');
        }
      });
    return () => c.abort();
  }, [requestedId, id, type, tmdbToken]);

  // Fetch TMDB metadata
  useEffect(() => {
    if (!tmdbToken || !id) return;
    const c = new AbortController();
    const headers = { Authorization: `Bearer ${tmdbToken}`, accept: 'application/json' };
    const fetchMeta = (path: string) => fetch(`${TMDB}/${path}?language=en-US`, { signal: c.signal, headers });
    const path = type === 'movie' ? 'movie/' + id : 'tv/' + id;

    fetchMeta(path)
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d =>
        setMeta(m => ({
          ...m,
          title: type === 'movie' ? d.title || requestedTitle : d.name || requestedTitle,
          overview: d.overview || '',
          poster: d.poster_path ? IMAGE + d.poster_path : '',
          backdrop: d.backdrop_path ? IMAGE + d.backdrop_path : '',
          numberOfEpisodes: d.number_of_episodes,
          numberOfSeasons: d.number_of_seasons,
          year: String((type === 'movie' ? d.release_date : d.first_air_date) || '').slice(0, 4),
          genre: (d.genres || []).slice(0, 2).map((g: any) => g.name).join(' · '),
        }))
      )
      .catch(() => {});

    fetchMeta(`${type === 'movie' ? 'movie' : 'tv'}/${id}/credits`)
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => setMeta(m => ({ ...m, cast: (d.cast || []).slice(0, 3).map((x: any) => x.name) })))
      .catch(() => {});

    const ratingPath = type === 'movie' ? `movie/${id}/release_dates` : `tv/${id}/content_ratings`;
    fetchMeta(ratingPath)
      .then(r => (r.ok ? r.json() : Promise.reject()))
      .then(d => {
        const rows =
          type === 'movie'
            ? (d.results || []).flatMap((country: any) =>
                (country.release_dates || []).map((release: any) => ({ ...release, iso_3166_1: country.iso_3166_1 }))
              )
            : d.results || [];
        const value =
          ['ZA', 'US'].map(code => rows.find((x: any) => x.iso_3166_1 === code && (x.certification || x.rating))).find(Boolean) ||
          rows.find((x: any) => x.certification || x.rating);
        if (value) setMeta(m => ({ ...m, rating: value.certification || value.rating }));
      })
      .catch(() => {});

    if (type === 'tv') {
      fetchMeta(`tv/${id}/season/${currentSeason}`)
        .then(r => (r.ok ? r.json() : Promise.reject()))
        .then(d => setMeta(m => ({ ...m, poster: d.poster_path ? IMAGE + d.poster_path : m.poster })))
        .catch(() => {});
      fetchMeta(`tv/${id}/season/${currentSeason}/episode/${currentEpisode}`)
        .then(r => (r.ok ? r.json() : Promise.reject()))
        .then(d => setMeta(m => ({ ...m, episodeTitle: d.name, episodeOverview: d.overview || '' })))
        .catch(() => {});
    }

    return () => c.abort();
  }, [id, type, currentSeason, currentEpisode]);

  // Playback engine: HLS/MP4, smart audio track priority, CORS safe-guard, pre-buffering, and slow-network step-down
  useEffect(() => {
    const v = video.current;
    if (!v || !source) return;

    // A verified standby deck has already loaded and started this exact source.
    // Do not tear it down and reload it when React updates the selected source.
    if (
      handoffSourceUrlRef.current === source.url &&
      dualDeckRef.current?.activeVideo === v
    ) {
      handoffSourceUrlRef.current = null;
      const promotedHls = dualDeckRef.current.activeHls;
      hls.current = promotedHls;
      setBusy(false);
      setStarted(true);
      playbackStartedRef.current = true;
      setPlaying(!v.paused);
      setDuration(v.duration || 0);
      setClock(v.currentTime || 0);
      const rank = resolutionRankFromDimensions(v.videoWidth, v.videoHeight);
      setPlaybackResolution(rank > 0 ? `${formatQualityLabel(rank)} · ${source.serverName}` : `${formatQualityLabel(source.quality)} · ${source.serverName}`);
      manualHlsAudioTrack.current = null;
      lowBufferSamples.current = 0;
      stallCount.current = 0;
      highestHlsLevel.current = promotedHls?.levels?.length
        ? promotedHls.levels.reduce((best, level, index, levels) =>
            (level.height || 0) > (levels[best]?.height || 0) ? index : best, 0)
        : -1;
      if (promotedHls?.audioTracks?.length) {
        const optimal = selectOptimalHlsAudioTrack(promotedHls.audioTracks, audioCapsRef.current, activeLanguageRef.current);
        if (optimal >= 0) promotedHls.audioTrack = optimal;
        setHlsAudioTracks(normalizeHlsAudioTracks(promotedHls.audioTracks, promotedHls.audioTrack, audioCapsRef.current));
      } else {
        setHlsAudioTracks([]);
      }
      dspRef.current?.destroy();
      dspRef.current = null;
      setDspStatus(corsBlockedUrls.current.has(source.url) ? 'native-fallback' : 'pending');
      window.setTimeout(() => ensureDspEngaged(), 0);
      sourceTransitionPendingRef.current = false;
      backgroundQualitySwitchRef.current = false;
      return;
    }

    const backgroundQualitySwitch = backgroundQualitySwitchRef.current;
    backgroundQualitySwitchRef.current = false;
    if (qualityModeRef.current === 'manual') {
      setQuality(prev => (prev.startsWith('hls:') ? prev : 'source:' + source.id));
    } else {
      setQuality('Auto');
    }

    hls.current?.destroy();
    hls.current = null;
    dualDeckRef.current?.setActiveHls(null, source);
    let effectHls: Hls | null = null;
    manualHlsAudioTrack.current = null;
    highestHlsLevel.current = -1;
    lowBufferSamples.current = 0;
    stallCount.current = 0;
    setHlsAudioTracks([]);
    setPlaybackResolution(`Connecting (${formatQualityLabel(source.quality)}) · ${source.serverName}`);
    setBusy(!backgroundQualitySwitch);
    setErrorMessage('');

    const corsBlocked = corsBlockedUrls.current.has(source.url);
    setDspStatus(corsBlocked ? 'native-fallback' : dspRef.current?.isAttachedTo(v) ? 'active' : 'pending');

    let hasStarted = false;
    let restoredPosition = false;
    let qualityVerified = false;
    let disposed = false;
    let failoverStarted = false;
    let noVideoTimer: number | null = null;
    let startupTimeout: number | null = null;

    const clearStartupWatchdog = () => {
      if (startupTimeout !== null) {
        window.clearTimeout(startupTimeout);
        startupTimeout = null;
      }
    };

    // A slow but progressing source must not be abandoned. Only recover when
    // startup has made no observable progress for 20 seconds.
    const resetStartupWatchdog = () => {
      if (disposed || hasStarted || failoverStarted) return;
      clearStartupWatchdog();
      startupTimeout = window.setTimeout(() => {
        startupTimeout = null;
        if (!disposed && !hasStarted && !failoverStarted) tryFallbackOrFailover();
      }, 20000);
    };

    const clearNoVideoTimer = () => {
      if (noVideoTimer !== null) {
        window.clearTimeout(noVideoTimer);
        noVideoTimer = null;
      }
    };

    const tryFallbackOrFailover = () => {
      if (disposed || failoverStarted) return;
      clearNoVideoTimer();
      clearStartupWatchdog();

      // CORS Safe-Guard: if crossOrigin="anonymous" caused a direct stream error,
      // fall back cleanly to un-CORS native pass-through playback so audio never mutes or breaks.
      if (v.getAttribute('crossorigin') === 'anonymous' && !corsBlockedUrls.current.has(source.url)) {
        corsBlockedUrls.current.add(source.url);
        sourceSwitchPosition.current = v.currentTime || 0;
        setDspStatus('native-fallback');
        if (dspRef.current?.isAttachedTo(v)) {
          dspRef.current.destroy();
          dspRef.current = null;
          setVideoKey(k => k + 1);
          return;
        }
        // Permit one later genuine failure from this native CORS retry.
        failoverStarted = false;
        v.removeAttribute('crossorigin');
        resetStartupWatchdog();
        v.src = source.url;
        v.load();
        return;
      }

      failoverStarted = true;
      failedUrls.current.add(source.url);
      sourceSwitchPosition.current = v.currentTime || 0;
      const nextCandidate = [source.fallbackUrl || '', ...(source.candidateUrls || [])].find(
        u => !!u && !failedUrls.current.has(u)
      );
      if (nextCandidate) {
        setSources(prev =>
          prev.map((item, i) => (i === active ? { ...item, url: nextCandidate, fallbackUrl: '' } : item))
        );
        setBusy(true);
      } else {
        transitionSource(source.id, 'error');
      }
    };

    const scheduleVideoTrackCheck = () => {
      if (disposed) return;
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        clearNoVideoTimer();
        return;
      }
      if (v.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && noVideoTimer === null) {
        noVideoTimer = window.setTimeout(() => {
          noVideoTimer = null;
          if (disposed) return;
          if (v.videoWidth === 0 || v.videoHeight === 0) {
            tryFallbackOrFailover();
          }
        }, 1800);
      }
    };

    const updateResolution = () => {
      if (disposed) return;
      if (v.videoWidth > 0 && v.videoHeight > 0) {
        clearNoVideoTimer();
        const confirmedRank = resolutionRankFromDimensions(v.videoWidth, v.videoHeight);
        if (confirmedRank > 0) {
          setPlaybackResolution(`${formatQualityLabel(confirmedRank)} · ${source.serverName}`);
        }

        const isMultiLevelHls = !!(hls.current && hls.current.levels.length > 1);
        if (!isMultiLevelHls && !qualityVerified && confirmedRank > 0) {
          qualityVerified = true;
          const advertisedRank = qualityRank(source.quality);
          if (advertisedRank !== confirmedRank) {
            setSources(prev =>
              prev.map((item, idx) => (idx === active ? { ...item, quality: confirmedRank + 'p' } : item))
            );
          }

          // Higher-quality external sources are verified after playback starts, in the background.
        }
      } else {
        scheduleVideoTrackCheck();
      }
    };

    const ready = () => {
      if (disposed || hasStarted) return;
      if (v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) return;
      if (v.videoWidth === 0 || v.videoHeight === 0) {
        scheduleVideoTrackCheck();
        return;
      }

      if (sourceSwitchPosition.current !== null && !restoredPosition && Number.isFinite(v.duration) && v.duration > 0) {
        try {
          const target = Math.min(sourceSwitchPosition.current, Math.max(0, v.duration - 0.5));
          if (Math.abs(v.currentTime - target) > 0.75) {
            v.currentTime = target;
            sourceSwitchPosition.current = null;
            restoredPosition = true;
            // Do not resume at the beginning while the replacement seeks to the
            // saved playhead. The seeked event re-enters ready() below.
            if (v.seeking) return;
          } else {
            sourceSwitchPosition.current = null;
            restoredPosition = true;
          }
        } catch {
          // If seeking is not available yet, keep the source and let the browser recover.
          restoredPosition = false;
        }
      }
      if (v.seeking) return;

      // Start as soon as the browser has decoded video and has future data.
      // Do not wait for a multi-second buffer target before beginning playback.
      hasStarted = true;
      if (hls.current) hls.current.autoLevelCapping = -1;
      clearStartupWatchdog();
      setDuration(v.duration || 0);
      updateResolution();
      void autoplay();
    };

    resetStartupWatchdog();

    v.addEventListener('loadedmetadata', () => {
      resetStartupWatchdog();
      updateResolution();
    });
    v.addEventListener('loadeddata', () => {
      resetStartupWatchdog();
      updateResolution();
    });
    v.addEventListener('resize', updateResolution);
    v.addEventListener('playing', updateResolution);
    v.addEventListener('seeked', ready);
    v.addEventListener('canplay', () => {
      resetStartupWatchdog();
      ready();
    });
    v.addEventListener('canplaythrough', () => {
      resetStartupWatchdog();
      ready();
    });
    v.addEventListener('progress', () => {
      resetStartupWatchdog();
      ready();
    });

    const syncHlsAudioTracks = (h: Hls, autoSelectOptimal: boolean) => {
      const tracks = h.audioTracks || [];
      if (!tracks.length) {
        setHlsAudioTracks([]);
        return;
      }
      if (autoSelectOptimal && manualHlsAudioTrack.current === null) {
        const optimal = selectOptimalHlsAudioTrack(
          tracks,
          audioCapsRef.current,
          activeLanguageRef.current
        );
        if (optimal >= 0 && optimal !== h.audioTrack) {
          h.audioTrack = optimal;
        }
      }
      setHlsAudioTracks(normalizeHlsAudioTracks(tracks, h.audioTrack, audioCapsRef.current));
    };

    const useHls = isHlsUrl(source.url, source.mimeType, source.sourceType);
    const useMp4 = isMp4Url(source.url, source.mimeType, source.sourceType);
    if (useHls && Hls.isSupported()) {
      // MSE blob URLs are same-origin; clear crossOrigin so Safari/MSE never blocks attach
      v.removeAttribute('crossorigin');

      const h = new Hls({
        enableWorker: true,
        capLevelToPlayerSize: false,
        startLevel: -1,
        abrEwmaDefaultEstimate: 100_000_000,
        abrBandWidthFactor: 0.9,
        abrBandWidthUpFactor: 0.75,
        maxBufferLength: 60,
        maxMaxBufferLength: 120,
        maxBufferSize: 120 * 1000 * 1000,
        backBufferLength: 45,
        startFragPrefetch: true,
        manifestLoadingTimeOut: 8000,
        fragLoadingTimeOut: 12000,
        xhrSetup: (xhr: XMLHttpRequest) => {
          applyHlsRequestHeaders(xhr, source.headers);
        },
      });
      hls.current = h;
      effectHls = h;
      dualDeckRef.current?.setActiveHls(h, source);

      const isLevelSupported = (level: { videoCodec?: string; audioCodec?: string }) => {
        if (typeof MediaSource === 'undefined') return true;
        const codecs = [level.videoCodec, level.audioCodec].filter(Boolean).join(', ');
        if (!codecs) return true;
        const mimeType = level.videoCodec ? 'video/mp4' : 'audio/mp4';
        try {
          return MediaSource.isTypeSupported(`${mimeType}; codecs="${codecs}"`);
        } catch {
          return false;
        }
      };

      const levelRank = (level: { width?: number; height?: number }) =>
        resolutionRankFromDimensions(level.width || 0, level.height || 0);

      h.on(Hls.Events.MANIFEST_PARSED, () => {
        resetStartupWatchdog();
        const levels = h.levels || [];
        if (levels.length) {
          const candidates = levels.map((level, index) => ({
            level,
            index,
            supported: isLevelSupported(level),
            rank: levelRank(level),
          }));
          const supportedCandidates = candidates.filter(c => c.supported);
          // Never force a codec the browser has reported it cannot decode.
          // If the browser cannot positively identify a supported level, leave
          // HLS.js in automatic mode instead of forcing the highest unsupported one.
          if (!supportedCandidates.length) {
            highestHlsLevel.current = -1;
            h.startLevel = -1;
            h.currentLevel = -1;
            h.nextLevel = -1;
            h.loadLevel = -1;
          } else {
            const middleCandidates = supportedCandidates.filter(c => c.rank >= 1080 && c.rank <= 1440);
            const lowerCandidates = supportedCandidates.filter(c => c.rank > 0 && c.rank < 1080);
            const startupCandidates = middleCandidates.length
              ? middleCandidates
              : lowerCandidates.length
                ? lowerCandidates
                : supportedCandidates;
            const preferredEntry = startupCandidates.reduce((best, cur) => {
              if (cur.rank !== best.rank) {
                return middleCandidates.length || lowerCandidates.length
                  ? (cur.rank > best.rank ? cur : best)
                  : (cur.rank < best.rank ? cur : best);
              }
              return (cur.level.bitrate || 0) > (best.level.bitrate || 0) ? cur : best;
            }, startupCandidates[0]);

            const highest = preferredEntry.index;
            highestHlsLevel.current = supportedCandidates.reduce((best, cur) => cur.rank > best.rank ? cur : best, supportedCandidates[0]).index;
            h.startLevel = highest;
            h.autoLevelCapping = highest;
            h.currentLevel = -1;
            h.nextLevel = -1;
            h.loadLevel = highest;

            const topRank = preferredEntry.rank;
            if (topRank > 0) {
            const advertisedRank = qualityRank(source.quality);
            if (advertisedRank !== topRank) {
              setSources(prev =>
                prev.map((item, idx) => (idx === active ? { ...item, quality: topRank + 'p' } : item))
              );
            }
            setPlaybackResolution(`Buffering ${formatQualityLabel(topRank)} · ${source.serverName}`);

            // Keep this source selected; external quality upgrades are probed after playback starts.
          }
          }
        }
        syncHlsAudioTracks(h, true);
      });

      h.on(Hls.Events.AUDIO_TRACKS_UPDATED, () => syncHlsAudioTracks(h, true));
      h.on(Hls.Events.AUDIO_TRACK_SWITCHED, () => syncHlsAudioTracks(h, false));

      h.on(Hls.Events.LEVEL_SWITCHED, (_, data) => {
        const lvl = h.levels?.[data.level];
        if (lvl) {
          const lvlRank = levelRank(lvl);
          if (lvlRank > 0 && v.videoWidth === 0) {
            setPlaybackResolution(`Buffering ${formatQualityLabel(lvlRank)} · ${source.serverName}`);
          }
        }
        updateResolution();
      });
      h.on(Hls.Events.FRAG_CHANGED, updateResolution);
      h.on(Hls.Events.FRAG_BUFFERED, () => {
        resetStartupWatchdog();
        ready();
      });
      h.on(Hls.Events.ERROR, (_, d) => {
        if (disposed) return;
        if (d.fatal) {
          tryFallbackOrFailover();
          return;
        }
        if (
          qualityModeRef.current === 'auto' &&
          (d.details === Hls.ErrorDetails.BUFFER_STALLED_ERROR ||
            d.details === Hls.ErrorDetails.FRAG_LOAD_TIMEOUT ||
            d.details === Hls.ErrorDetails.FRAG_LOAD_ERROR ||
            d.details === Hls.ErrorDetails.LEVEL_LOAD_ERROR ||
            d.details === Hls.ErrorDetails.BUFFER_ADD_CODEC_ERROR)
        ) {
          const now = Date.now();
          if (now - lastAdaptiveSwitch.current >= 5000) {
            if (h.levels.length > 1) {
              const cur = h.currentLevel >= 0 ? h.currentLevel : h.loadLevel;
              if (cur > 0) {
                h.currentLevel = cur - 1;
                lastAdaptiveSwitch.current = now;
              }
            }
          }
        }
      });

      h.loadSource(source.url);
      h.attachMedia(v);
    } else if (useMp4) {
      // MP4 is played by the browser's native media pipeline. Do not force
      // crossOrigin="anonymous": many valid file hosts do not send CORS headers,
      // and native video playback does not require CORS unless JS reads media data.
      // Supplying an explicit <source type> also helps browsers identify MP4
      // links whose URLs have query strings or no .mp4 filename extension.
      v.removeAttribute('crossorigin');
      v.removeAttribute('src');
      v.replaceChildren();
      v.preload = 'auto';
      setDspStatus('native-fallback');
      const mediaSource = document.createElement('source');
      mediaSource.src = source.url;
      mediaSource.type = source.mimeType?.toLowerCase().startsWith('video/')
        ? source.mimeType
        : 'video/mp4';
      v.appendChild(mediaSource);
      v.onerror = tryFallbackOrFailover;
      v.load();
    } else {
      dualDeckRef.current?.setActiveHls(null, source);
      if (!corsBlocked) {
        v.crossOrigin = 'anonymous';
      } else {
        v.removeAttribute('crossorigin');
      }
      v.preload = 'auto';
      v.src = source.url;
      v.onerror = tryFallbackOrFailover;
      v.load();
    }

    return () => {
      disposed = true;
      clearNoVideoTimer();
      clearStartupWatchdog();
      if (effectHls && hls.current === effectHls) {
        effectHls.destroy();
        hls.current = null;
      }
      v.removeEventListener('seeked', ready);
      v.removeEventListener('canplay', ready);
      v.removeEventListener('canplaythrough', ready);
      v.removeEventListener('progress', ready);
      v.removeEventListener('loadedmetadata', updateResolution);
      v.removeEventListener('loadeddata', updateResolution);
      v.removeEventListener('resize', updateResolution);
      v.removeEventListener('playing', updateResolution);
      v.onerror = null;
    };
  }, [active, source?.url, videoKey, transitionSource, autoplay]);

  // Race an alternate provider on the standby deck while the first selected
  // source is starting. Whichever deck proves real playback first wins; the
  // active deck is never interrupted while the candidate is being tested.
  useEffect(() => {
    const engine = dualDeckRef.current;
    if (!engine || started || sources.length < 2 || upgradeProbeInFlight.current) return;
    const initialSource = sources[active];
    if (!initialSource) return;
    let cancelled = false;
    upgradeProbeInFlight.current = true;
    const candidates = sources.map((item, index) => ({ item, index, rank: qualityRank(item.quality) }))
      .filter(candidate => candidate.index !== active && !failed.current.has(candidate.item.id))
      .sort((a, b) => Number(sourceMatchesLanguage(b.item, 'en')) - Number(sourceMatchesLanguage(a.item, 'en')) ||
        Number(b.rank >= 1080 && b.rank <= 1440) - Number(a.rank >= 1080 && a.rank <= 1440) || b.rank - a.rank);
    (async () => {
      try {
        for (const candidate of candidates.slice(0, 3)) {
          if (cancelled || playbackStartedRef.current || video.current !== engine.activeVideo || sources[active]?.id !== initialSource.id) break;
          const probe = await engine.prepareStandby(candidate.item, 0, 'en');
          if (cancelled || playbackStartedRef.current || video.current !== engine.activeVideo || sources[active]?.id !== initialSource.id) {
            engine.clearStandby();
            break;
          }
          if (!probe.playable) { engine.clearStandby(); continue; }
          if (playbackStartedRef.current) { engine.clearStandby(); break; }
          const previousVideo = video.current;
            sourceTransitionPendingRef.current = true;
          const promoted = await engine.commitStandby();
          if (cancelled || started) {
            // If playback began during the asynchronous play() handoff, retain
            // whichever deck is now active and let the normal flow continue.
          }
          video.current = promoted;
            hls.current = engine.activeHls;
          previousVideo.pause();
          handoffSourceUrlRef.current = candidate.item.url;
          activeLanguageRef.current = 'en';
          setActiveDeckId(engine.activeDeckId);
          setActive(candidate.index);
          setStarted(true);
          playbackStartedRef.current = true;
          setPlaying(true);
          setBusy(false);
          setDuration(promoted.duration || 0);
          setClock(promoted.currentTime || 0);
          lastTelemetryPosition.current = promoted.currentTime || 0;
          promoted.onerror = () => { void transitionSource(candidate.item.id, 'error'); };
          if (hls.current) hls.current.on(Hls.Events.ERROR, (_event, data) => { if (data.fatal) void transitionSource(candidate.item.id, 'error'); });
          sourceTransitionPendingRef.current = false;
          engine.clearStandby();
          break;
        }
      } finally {
        upgradeProbeInFlight.current = false;
        if (playbackStartedRef.current) setQualityProbeTick(tick => tick + 1);
      }
    })();
    return () => { cancelled = true; };
  }, [started, active, sources]);

  // Verify and prepare higher-quality sources on the persistent standby deck.
  // The visible deck keeps playing until the standby deck proves playback at
  // the current playhead and is promoted successfully.
  useEffect(() => {
    const engine = dualDeckRef.current;
    if (!started || busy || !playing || qualityModeRef.current !== 'auto' || !source || !engine) return;
    if (upgradeProbeInFlight.current) return;

    const liveDeck = video.current;
    if (!liveDeck) return;
    let activeBufferAhead = 0;
    for (let i = 0; i < liveDeck.buffered.length; i += 1) {
      if (liveDeck.currentTime >= liveDeck.buffered.start(i) - 0.25 && liveDeck.currentTime <= liveDeck.buffered.end(i)) {
        activeBufferAhead = liveDeck.buffered.end(i) - liveDeck.currentTime;
        break;
      }
    }
    // Do not compete with a stream that is already running low on buffer.
    if (activeBufferAhead < 8) {
      const retryTimer = window.setTimeout(() => setQualityProbeTick(tick => tick + 1), 5000);
      return () => window.clearTimeout(retryTimer);
    }

    const currentRank = qualityRank(source.quality);
    const targetLang = qualityModeRef.current === 'manual' ? activeLanguageRef.current : 'en';
    const currentFormat = isHlsUrl(source.url, source.mimeType, source.sourceType)
      ? 'hls'
      : isMp4Url(source.url, source.mimeType, source.sourceType) ? 'mp4' : 'other';
    const currentLevel = hls.current?.levels?.[
      hls.current.currentLevel >= 0 ? hls.current.currentLevel : hls.current.loadLevel
    ];
    const currentVideoCodec = String(currentLevel?.videoCodec || '').toLowerCase();
    const currentAudioCodec = String(currentLevel?.audioCodec || '').toLowerCase();

    const candidates = sources
      .map((item, index) => {
        const format = isHlsUrl(item.url, item.mimeType, item.sourceType)
          ? 'hls'
          : isMp4Url(item.url, item.mimeType, item.sourceType) ? 'mp4' : 'other';
        const declaredCodec = String(item.mimeType || '').toLowerCase();
        const sameCodec = !!currentVideoCodec &&
          declaredCodec.includes(currentVideoCodec) &&
          (!currentAudioCodec || declaredCodec.includes(currentAudioCodec));
        const rank = qualityRank(item.quality);
        const middleGround = rank >= 1080 && rank <= 1440;
        return { item, index, rank, format, sameFormat: format === currentFormat, sameCodec, middleGround };
      })
      .filter(candidate =>
        candidate.index !== active &&
        candidate.rank > currentRank &&
        sourceMatchesLanguage(candidate.item, targetLang) &&
        !failed.current.has(candidate.item.id) &&
        !downgraded.current.has(candidate.item.id) &&
        !upgradeAttempted.current.has(candidate.item.id)
      )
      .sort((a, b) =>
        Number(b.sameCodec) - Number(a.sameCodec) ||
        Number(b.sameFormat) - Number(a.sameFormat) ||
        Number(b.middleGround) - Number(a.middleGround) ||
        a.rank - b.rank
      );

    if (!candidates.length) return;
    let cancelled = false;
    upgradeProbeInFlight.current = true;

    (async () => {
      try {
        const liveVideo = video.current;
        if (!liveVideo) return;
        const livePosition = liveVideo.currentTime || 0;
        let selected: (typeof candidates)[number] | null = null;

        for (const candidate of candidates.slice(0, 4)) {
          if (cancelled || qualityModeRef.current !== 'auto' || !playing) break;
          upgradeAttempted.current.add(candidate.item.id);

          // This is not an off-screen disposable probe: the same standby deck
          // that is tested is retained for the eventual handoff.
          const result = await engine.prepareStandby(candidate.item, livePosition, targetLang);
          if (cancelled) {
            engine.clearStandby();
            break;
          }
          if (!result.playable) {
            engine.clearStandby();
            continue;
          }

          selected = candidate;
          break;
        }

        if (
          cancelled ||
          !selected ||
          video.current !== liveVideo ||
          qualityModeRef.current !== 'auto' ||
          sources[active]?.id !== source.id ||
          !playing
        ) {
          if (!selected) engine.clearStandby();
          return;
        }

        const oldVideo = liveVideo;
        sourceTransitionPendingRef.current = true;
        const promotedVideo = await engine.commitStandby();

        // Transfer ownership before pausing the old element so its pause event
        // cannot be mistaken for a user pause by the active-deck event handlers.
        video.current = promotedVideo;
        hls.current = engine.activeHls;
        oldVideo.onerror = null;
        oldVideo.pause();
        promotedVideo.onerror = () => transitionSource(selected!.item.id, 'error');
        if (hls.current) {
          hls.current.on(Hls.Events.ERROR, (_event, data) => {
            if (data.fatal) transitionSource(selected!.item.id, 'error');
          });
        }
        handoffSourceUrlRef.current = selected.item.url;
        sourceSwitchPosition.current = null;
        lastAdaptiveSwitch.current = Date.now();
        activeLanguageRef.current = targetLang;
        setActiveDeckId(engine.activeDeckId);
        setActive(selected.index);
        setBusy(false);
        setStarted(true);
        setPlaying(true);
        setDuration(promotedVideo.duration || 0);
        setClock(promotedVideo.currentTime || 0);
        lastTelemetryPosition.current = promotedVideo.currentTime || 0;
      } catch {
        engine.clearStandby();
        sourceTransitionPendingRef.current = false;
      } finally {
        upgradeProbeInFlight.current = false;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [started, busy, playing, active, source, sources, qualityProbeTick]);



  // Continuous buffer monitoring: gradual High -> Low step-down when network cannot sustain smooth playback
  useEffect(() => {
    const timer = window.setInterval(() => {
      const v = video.current;
      if (!v || busy || !started || !playing || !source) return;
      if (qualityModeRef.current !== 'auto') return;

      const now = Date.now();
      if (now - lastAdaptiveSwitch.current < 10000) return;

      let ahead = 0;
      for (let i = 0; i < v.buffered.length; i++) {
        if (v.currentTime >= v.buffered.start(i) - 0.25 && v.currentTime <= v.buffered.end(i)) {
          ahead = v.buffered.end(i) - v.currentTime;
          break;
        }
      }

      if (ahead < 2.5 || v.readyState < HTMLMediaElement.HAVE_FUTURE_DATA) {
        lowBufferSamples.current += 1;
        healthyBufferSince.current = 0;
        if (lowBufferSamples.current >= 2) {
          lowBufferSamples.current = 0;
          const engine = hls.current;
          if (engine && engine.levels.length > 1) {
            const current = engine.currentLevel >= 0
              ? engine.currentLevel
              : engine.loadLevel >= 0 ? engine.loadLevel : engine.nextAutoLevel;
            if (current > 0) {
              engine.currentLevel = current - 1;
              lastAdaptiveSwitch.current = now;
              return;
            }
          }
          // If the active HLS ladder is already at its lowest level (or this
          // is a direct stream), attempt a verified cross-provider downgrade.
          // The visible deck stays alive while the standby deck is tested.
          void transitionSource(source.id, 'downgrade');
        }
        return;
      }

      lowBufferSamples.current = 0;

      if (ahead >= 25) {
        if (!healthyBufferSince.current) healthyBufferSince.current = now;
        if (now - healthyBufferSince.current >= 45000) {
          const engine = hls.current;
          if (engine && engine.levels.length > 1) {
            const current = engine.currentLevel >= 0 ? engine.currentLevel : engine.loadLevel;
            if (current < highestHlsLevel.current) {
              engine.currentLevel = current + 1;
              lastAdaptiveSwitch.current = now;
            }
            healthyBufferSince.current = 0;
            return;
          }

          // External source upgrades are intentionally not automatic while
          // playback is active. A verified replacement still requires a media
          // element handoff in this player and is not gapless on the single deck.
          // Preserve the working stream; HLS quality changes remain in-engine.
          healthyBufferSince.current = 0;
        }
      } else {
        healthyBufferSince.current = 0;
      }
    }, 3000);

    return () => window.clearInterval(timer);
  }, [active, busy, started, playing, source, sources, transitionSource]);

  useEffect(() => {
    if (!busy) return;
    const frame = window.requestAnimationFrame(() => document.querySelector<HTMLButtonElement>('.loading-exit')?.focus());
    return () => window.cancelAnimationFrame(frame);
  }, [busy, active]);

  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.volume = volume;
    v.playbackRate = speed;
    if (mutedFallback.current && !v.paused) {
      v.muted = false;
      mutedFallback.current = false;
    }
  }, [volume, speed]);

  // Subtitle loader: handles VTT and SRT (including proxy-encoded SRT URLs with fallback)
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    v.querySelectorAll('track').forEach(t => t.remove());
    if (subIndex < 0 || !subs[subIndex]) return;

    let obj: string | undefined;
    let stop = false;
    const s = subs[subIndex];

    const loadSubtitleText = async (url: string) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return r.text();
    };

    (async () => {
      let src = s.url;
      if (isSrtSubtitle(s)) {
        let raw: string;
        try {
          raw = await loadSubtitleText(src);
        } catch {
          if (s.fallbackUrl) {
            raw = await loadSubtitleText(s.fallbackUrl);
          } else {
            throw new Error('Failed to load SRT subtitle');
          }
        }
        obj = URL.createObjectURL(new Blob([convertSrtToVtt(raw)], { type: 'text/vtt' }));
        src = obj;
      }
      if (stop) return;
      const t = document.createElement('track');
      t.kind = 'subtitles';
      t.label = s.label || languageDisplayName(s.languageCode);
      t.srclang = (s.languageCode || 'en').slice(0, 2);
      t.src = src;
      t.default = true;
      v.appendChild(t);
      t.track.mode = 'showing';
    })().catch(() => {});

    return () => {
      stop = true;
      if (obj) URL.revokeObjectURL(obj);
    };
  }, [subs, subIndex, activeDeckId]);

  useEffect(() => {
    const t = window.setTimeout(() => setSlowMessage(true), 8000);
    return () => window.clearTimeout(t);
  }, []);

  const unlock = useCallback(() => {
    if (video.current && mutedFallback.current) {
      video.current.muted = false;
      mutedFallback.current = false;
    }
    ensureDspEngaged();
  }, [ensureDspEngaged]);

  const togglePlay = () => {
    unlock();
    if (video.current?.paused) void video.current.play();
    else video.current?.pause();
  };

  const seek = (n: number) => {
    if (video.current) {
      video.current.currentTime = Math.max(0, Math.min(video.current.duration || Infinity, video.current.currentTime + n));
    }
  };

  const changeLanguage = useCallback(
    (rawCode: string) => {
      const code = normalizeLanguageCode(rawCode);
      if (code === 'und') return;
      activeLanguageRef.current = code;
      qualityModeRef.current = 'auto';
      hasDowngraded.current = false;
      downgraded.current.clear();

      const candidates = sources
        .map((s, i) => ({
          s,
          i,
          exact: normalizeLanguageCode(s.languageCode) === code,
          rank: qualityRank(s.quality),
        }))
        .filter(x => (x.exact || sourceMatchesLanguage(x.s, code)) && !failed.current.has(x.s.id))
        .sort((a, b) => Number(b.exact) - Number(a.exact) || b.rank - a.rank);

      const bestIdx = candidates[0]?.i;
      if (bestIdx !== undefined && bestIdx !== active) {
        sourceSwitchPosition.current = video.current?.currentTime || 0;
        lastAdaptiveSwitch.current = Date.now();
        setBusy(true);
        setQuality('Auto');
        setActive(bestIdx);
      } else {
        setQuality('Auto');
        if (hls.current?.audioTracks?.length) {
          const optimal = selectOptimalHlsAudioTrack(hls.current.audioTracks, audioCapsRef.current, code);
          if (optimal >= 0) {
            manualHlsAudioTrack.current = null;
            hls.current.audioTrack = optimal;
          }
        }
      }

      setSubIndex(findBestSubtitleIndex(subs, code));
    },
    [sources, subs, active]
  );

  const selectHlsAudioTrack = (index: number) => {
    unlock();
    const h = hls.current;
    if (!h || !h.audioTracks?.[index]) return;
    manualHlsAudioTrack.current = index;
    h.audioTrack = index;
    setHlsAudioTracks(normalizeHlsAudioTracks(h.audioTracks, index, audioCapsRef.current));
    setActiveDockMenu(null);
  };

  const selectAudioProfile = (profile: AudioProfileId) => {
    setAudioProfile(profile);
    ensureDspEngaged(profile);
    setActiveDockMenu(null);
  };

  const exit = () => {
    window.parent.postMessage({ type: 'LUMINA_PLAYER_EXIT' }, PARENT_ORIGIN);
    window.dispatchEvent(new CustomEvent('lumina-player-exit'));
  };

  const addToWatchlist = async () => {
    if (watchlistInFlight.current || watchlistState === 'added') return;
    watchlistInFlight.current = true;
    const detail = {
      type,
      id,
      tmdbId: id,
      mediaType: type,
      season: type === 'tv' ? currentSeason : undefined,
      episode: type === 'tv' ? currentEpisode : undefined,
      title,
      poster: meta.poster,
      overview: summary,
      addedAt: new Date().toISOString(),
    };
    try {
      if (!watchlistConfig?.url || !watchlistConfig.token) {
        setWatchlistState('idle');
        return;
      }
      if (!id) throw new Error('A TMDB media ID is required to add this title to the watchlist.');
      setWatchlistState('adding');
      const payload = {
        platform_id: watchlistConfig.platformId ?? null,
        tmdb_id: Number(id) || id,
        media_type: type,
      };
      const response = await fetch(watchlistConfig.url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          Authorization: `Bearer ${watchlistConfig.token}`,
        },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error(`Watchlist API returned ${response.status}`);
      setWatchlistState('added');
      window.parent.postMessage({ type: 'LUMINA_WATCHLIST_RESULT', data: { success: true, media: detail } }, PARENT_ORIGIN);
    } catch (error) {
      setWatchlistState('error');
      window.parent.postMessage(
        {
          type: 'LUMINA_WATCHLIST_RESULT',
          data: { success: false, error: error instanceof Error ? error.message : 'Request failed', media: detail },
        },
        PARENT_ORIGIN
      );
    } finally {
      watchlistInFlight.current = false;
    }
  };

  useEffect(() => {
    const move = (d: number) => {
      const els = Array.from(
        document.querySelectorAll<HTMLElement>(
          '.loading-exit,.paused-experience button,.paused-experience select,.next-episode,.control-dock button,.menu button,.menu select'
        )
      ).filter(e => e.offsetParent !== null);
      if (!els.length) return;
      const i = els.indexOf(document.activeElement as HTMLElement);
      els[(i + d + els.length) % els.length].focus();
      els[(i + d + els.length) % els.length].scrollIntoView({ block: 'nearest' });
    };

    const key = (e: KeyboardEvent) => {
      unlock();
      const el = e.target as HTMLElement | null;
      const inMenu = !!el?.closest('.menu');
      const inControls = !!el?.closest('.control-dock');
      const inPausedAction = !!el?.closest('.paused-experience');
      const inNext = !!el?.closest('.next-episode');
      const inLoading = !!el?.closest('.loading-exit');

      if (e.key === 'Escape' && activeDockMenu) {
        e.preventDefault();
        setActiveDockMenu(null);
        return;
      }

      if (e.key === 'Enter' || e.key === ' ') {
        if (!inControls && !inMenu && !inPausedAction && !inNext && !inLoading) {
          e.preventDefault();
          togglePlay();
        }
        return;
      }

      if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        if (!inControls && !inMenu && !inPausedAction && !inNext && !inLoading) {
          e.preventDefault();
          setControlsVisible(true);
          window.requestAnimationFrame(() => {
            const target = busy
              ? document.querySelector<HTMLButtonElement>('.loading-exit')
              : !playing && started
                ? document.querySelector<HTMLButtonElement>('.paused-actions button')
                : document.querySelector<HTMLButtonElement>('.next-episode') ||
                  document.querySelector<HTMLButtonElement>('.control-dock button');
            target?.focus();
          });
        } else if (inLoading || inMenu || inPausedAction || inNext) {
          e.preventDefault();
          move(e.key === 'ArrowDown' ? 1 : -1);
        } else if (e.key === 'ArrowUp') {
          e.preventDefault();
          document.querySelector<HTMLElement>('.menu button,.menu select')?.focus();
        }
        return;
      }

      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        if (inMenu || inControls || inPausedAction || inNext || inLoading) {
          e.preventDefault();
          move(e.key === 'ArrowRight' ? 1 : -1);
        } else {
          e.preventDefault();
          seek(e.key === 'ArrowRight' ? 10 : -10);
        }
      }
    };

    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [sources, active, activeDockMenu, playing, started, busy, unlock]);

  useEffect(() => {
    nextStarted.current = false;
    nextPromptShown.current = false;
  }, [currentSeason, currentEpisode]);

  const loadEpisode = (target: { season: number; episode: number; name?: string } | null) => {
    if (!target) return;
    sourceSwitchPosition.current = null;
    nextStarted.current = true;
    setNextVisible(false);
    setNextEpisode(null);
    setCurrentSeason(target.season);
    setCurrentEpisode(target.episode);
    setMeta(m => ({ ...m, episodeTitle: target.name || '', episodeOverview: '' }));
    setSources([]);
    setHlsAudioTracks([]);
    setActive(0);
    setBusy(true);
    setStarted(false);
    setPlaying(false);
    setClock(0);
    setDuration(0);
    setPreviousEpisode(null);
  };

  const advanceEpisode = () => {
    if (!nextEpisode || nextStarted.current) return;
    loadEpisode(nextEpisode);
  };

  useEffect(() => {
    if (started && !busy && !playing) {
      setOverlayMounted(true);
      return;
    }
    if (playing) {
      const timer = window.setTimeout(() => setOverlayMounted(false), 360);
      return () => window.clearTimeout(timer);
    }
  }, [started, busy, playing]);

  useEffect(() => {
    const receiveConfig = (event: MessageEvent) => {
      if (
        event.source !== window.parent ||
        (PARENT_ORIGIN !== '*' && event.origin !== PARENT_ORIGIN) ||
        !event.data ||
        event.data.type !== 'LUMINA_CONFIG'
      ) {
        return;
      }
      const data = event.data.data || {};
      const bearer = data.bearerToken || data.authToken || data.token;
      const platform = data.platformId ?? data.platform_id ?? null;
      if (typeof bearer === 'string' && bearer.trim()) {
        setEmbedAuth({
          token: bearer.trim(),
          platformId: typeof platform === 'string' && platform.trim() ? platform.trim() : null,
        });
      }
      const config = data.watchlist;
      if (
        config &&
        typeof config.url === 'string' &&
        typeof config.token === 'string' &&
        (config.platformId === null ||
          config.platform_id === null ||
          typeof (config.platformId || config.platform_id) === 'string')
      ) {
        setWatchlistConfig({
          url: config.url,
          token: config.token,
          platformId: config.platformId || config.platform_id || null,
        });
      }
    };

    window.addEventListener('message', receiveConfig);
    return () => window.removeEventListener('message', receiveConfig);
  }, []);

  useEffect(() => {
    if (!controlsVisible && !activeDockMenu) {
      if (menuTimeout.current !== null) window.clearTimeout(menuTimeout.current);
      menuTimeout.current = null;
      return;
    }
    const hide = () => {
      setActiveDockMenu(null);
      setControlsVisible(false);
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      menuTimeout.current = null;
    };
    const reset = () => {
      if (menuTimeout.current !== null) window.clearTimeout(menuTimeout.current);
      menuTimeout.current = window.setTimeout(hide, 4000);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter', ' '].includes(event.key)) reset();
    };
    reset();
    window.addEventListener('pointerdown', reset, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('focusin', reset, true);
    window.addEventListener('wheel', reset, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', reset, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('focusin', reset, true);
      window.removeEventListener('wheel', reset);
      if (menuTimeout.current !== null) window.clearTimeout(menuTimeout.current);
    };
  }, [controlsVisible, activeDockMenu]);

  // Close popover when clicking outside .menu or .control-dock
  useEffect(() => {
    if (!activeDockMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target?.closest('.menu') && !target?.closest('.control-dock')) {
        setActiveDockMenu(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [activeDockMenu]);

  const postPlayerEvent = useCallback(
    (event: string) => {
      const v = video.current;
      if (!v) return;
      window.parent.postMessage(
        {
          type: 'PLAYER_EVENT',
          data: {
            event,
            currentTime: v.currentTime || 0,
            duration: Number.isFinite(v.duration) ? v.duration : 0,
            tmdbId: Number(id) || id,
            mediaType: type,
            ...(type === 'tv' ? { season: currentSeason, episode: currentEpisode } : {}),
          },
        },
        PARENT_ORIGIN
      );
    },
    [id, currentSeason, currentEpisode]
  );

  // TV next/previous episode lookup
  useEffect(() => {
    if (type !== 'tv' || !tmdbToken || !id) return;
    const c = new AbortController();
    const headers = { Authorization: `Bearer ${tmdbToken}`, accept: 'application/json' };
    const get = (p: string) => fetch(`${TMDB}/${p}?language=en-US`, { headers, signal: c.signal }).then(r => (r.ok ? r.json() : Promise.reject()));

    (async () => {
      try {
        const show = await get(`tv/${id}`);
        const seasons = (show.seasons || [])
          .filter((x: any) => x.season_number > 0 && x.episode_count > 0)
          .sort((a: any, b: any) => a.season_number - b.season_number);
        const current = await get(`tv/${id}/season/${currentSeason}`);
        const episodes = (current.episodes || [])
          .filter((x: any) => x.episode_number > 0)
          .sort((a: any, b: any) => a.episode_number - b.episode_number);
        const later = episodes.find((x: any) => x.episode_number > currentEpisode);
        const earlier = [...episodes].reverse().find((x: any) => x.episode_number < currentEpisode);

        if (later) {
          setNextEpisode({ season: currentSeason, episode: later.episode_number, name: later.name });
        } else {
          const following = seasons.find((x: any) => x.season_number > currentSeason);
          if (following) {
            const next = await get(`tv/${id}/season/${following.season_number}`);
            const first = (next.episodes || [])
              .filter((x: any) => x.episode_number > 0)
              .sort((a: any, b: any) => a.episode_number - b.episode_number)[0];
            setNextEpisode(first ? { season: following.season_number, episode: first.episode_number, name: first.name } : null);
          } else {
            setNextEpisode(null);
          }
        }

        if (earlier) {
          setPreviousEpisode({ season: currentSeason, episode: earlier.episode_number, name: earlier.name });
        } else {
          const prior = [...seasons].reverse().find((x: any) => x.season_number < currentSeason);
          if (prior) {
            const prevSeason = await get(`tv/${id}/season/${prior.season_number}`);
            const last = (prevSeason.episodes || [])
              .filter((x: any) => x.episode_number > 0)
              .sort((a: any, b: any) => b.episode_number - a.episode_number)[0];
            setPreviousEpisode(last ? { season: prior.season_number, episode: last.episode_number, name: last.name } : null);
          } else {
            setPreviousEpisode(null);
          }
        }
      } catch {
        setNextEpisode(null);
        setPreviousEpisode(null);
      }
    })();

    return () => c.abort();
  }, [id, currentSeason, currentEpisode]);

  useEffect(() => {
    if (!nextVisible) return;
    const timer = window.setInterval(
      () =>
        setNextSeconds(v => {
          if (v <= 1) {
            window.clearInterval(timer);
            setNextVisible(false);
            return 0;
          }
          return v - 1;
        }),
      1000
    );
    return () => window.clearInterval(timer);
  }, [nextVisible, nextEpisode]);

  useEffect(() => {
    const timer = window.setInterval(() => {
      const v = video.current;
      if (!v || !Number.isFinite(v.duration) || v.duration <= 0 || v.currentTime <= 0) return;
      const progress = { watched: v.currentTime, duration: v.duration };
      const now = Date.now();
      const base = {
        id: Number(id) || id,
        type,
        title,
        poster_path: meta.poster ? meta.poster.replace(IMAGE, '') : null,
        backdrop_path: meta.backdrop ? meta.backdrop.replace(IMAGE, '') : null,
        progress,
        last_updated: now,
      };
      const episodeKey = `s${currentSeason}e${currentEpisode}`;
      const episodeData = { season: String(currentSeason), episode: String(currentEpisode), progress, last_updated: now };
      if (type === 'tv') episodeProgress.current[episodeKey] = episodeData;
      const data =
        type === 'tv'
          ? {
              ...base,
              number_of_episodes: meta.numberOfEpisodes,
              number_of_seasons: meta.numberOfSeasons,
              last_season_watched: String(currentSeason),
              last_episode_watched: String(currentEpisode),
              show_progress: { ...episodeProgress.current },
            }
          : base;
      window.parent.postMessage({ type: 'MEDIA_DATA', data }, PARENT_ORIGIN);
      postPlayerEvent('timeupdate');
    }, 15000);
    return () => window.clearInterval(timer);
  }, [id, title, meta.poster, meta.backdrop, meta.numberOfEpisodes, meta.numberOfSeasons, currentSeason, currentEpisode, postPlayerEvent]);

  const fmt = (n: number) =>
    Number.isFinite(n) ? Math.floor(n / 60) + ':' + String(Math.floor(n % 60)).padStart(2, '0') : '0:00';

  const handleQualitySelect = (value: string) => {
    if (value === 'Auto') {
      qualityModeRef.current = 'auto';
      hasDowngraded.current = false;
      downgraded.current.clear();
      setQuality('Auto');

      const targetLang = 'en';
      const highestForLang = sources
        .map((s, i) => ({ s, i, rank: qualityRank(s.quality) }))
        .filter(x => sourceMatchesLanguage(x.s, targetLang) && !failed.current.has(x.s.id))
        .sort((a, b) => Number(b.rank >= 1080 && b.rank <= 1440) - Number(a.rank >= 1080 && a.rank <= 1440) || b.rank - a.rank)[0]?.i;

      if (highestForLang !== undefined && highestForLang !== active) {
        void handoffToSource(highestForLang, source?.id);
      } else if (hls.current && highestHlsLevel.current >= 0) {
        hls.current.currentLevel = highestHlsLevel.current;
        hls.current.nextLevel = highestHlsLevel.current;
        hls.current.loadLevel = highestHlsLevel.current;
      }
      return;
    }

    if (value.startsWith('hls:')) {
      qualityModeRef.current = 'manual';
      manualSourceSelectionPending.current = true;
      setQuality(value);
      const lvlIndex = Number(value.slice(4));
      if (hls.current) {
        hls.current.currentLevel = lvlIndex;
        hls.current.nextLevel = lvlIndex;
        hls.current.loadLevel = lvlIndex;
      }
      return;
    }

    if (value.startsWith('source:')) {
      const targetId = value.slice(7);
      const index = sources.findIndex(x => x.id === targetId);
      if (index < 0) return;

      const targetSource = sources[index];
      failed.current.delete(targetId);
      downgraded.current.delete(targetId);
      hasDowngraded.current = false;
      failedUrls.current.delete(targetSource.url);
      (targetSource.candidateUrls || []).forEach(u => failedUrls.current.delete(u));
      if (targetSource.fallbackUrl) failedUrls.current.delete(targetSource.fallbackUrl);

      qualityModeRef.current = 'manual';
      setQuality(value);
      setErrorMessage('');
      activeLanguageRef.current = targetSource.languageCode || activeLanguageRef.current;

      if (index !== active) {
        manualSourceSelectionPending.current = true;
        void handoffToSource(index, source?.id).then(switched => {
          if (!switched) {
            manualSourceSelectionPending.current = false;
            setSourceFallbackNotice('That source could not be verified. Your current stream has been kept.');
            if (sourceNoticeTimer.current !== null) window.clearTimeout(sourceNoticeTimer.current);
            sourceNoticeTimer.current = window.setTimeout(() => { setSourceFallbackNotice(''); sourceNoticeTimer.current = null; }, 7000);
          }
        });
      } else if (hls.current && highestHlsLevel.current >= 0) {
        hls.current.currentLevel = highestHlsLevel.current;
        hls.current.nextLevel = highestHlsLevel.current;
        hls.current.loadLevel = highestHlsLevel.current;
      } else {
        sourceSwitchPosition.current = video.current?.currentTime || 0;
        setBusy(true);
        setVideoKey(k => k + 1);
      }
    }
  };

  const videoEvents: VideoHTMLAttributes<HTMLVideoElement> = {
    onTimeUpdate: event => {
      if (event.currentTarget !== video.current) return;
      const v = event.currentTarget;
      setClock(v.currentTime || 0);
      if (playing && telemetryRef.current && v.currentTime - lastTelemetryPosition.current >= 60) {
        lastTelemetryPosition.current = v.currentTime;
        void telemetryRef.current.send('timeupdate', {
          position: v.currentTime, duration: v.duration || 0,
          season: type === 'tv' ? currentSeason : null,
          episode: type === 'tv' ? currentEpisode : null,
        });
      }
      if (type === 'tv' && nextEpisode && !nextStarted.current && !nextPromptShown.current &&
          v.duration > 0 && v.duration - v.currentTime <= 45) {
        nextPromptShown.current = true;
        setNextVisible(true);
        setNextSeconds(15);
      }
    },
    onDurationChange: event => {
      if (event.currentTarget === video.current) setDuration(event.currentTarget.duration || 0);
    },
    onResize: event => {
      if (event.currentTarget !== video.current) return;
      const rank = resolutionRankFromDimensions(event.currentTarget.videoWidth, event.currentTarget.videoHeight);
      if (rank > 0 && source) setPlaybackResolution(`${formatQualityLabel(rank)} · ${source.serverName}`);
    },
    onPlay: event => {
      if (event.currentTarget !== video.current) return;
      const v = event.currentTarget;
      setPlaying(true);
      lastTelemetryPosition.current = v.currentTime || 0;
      if (telemetryRef.current) {
        void telemetryRef.current.send('play', {
          position: v.currentTime || 0, duration: v.duration || 0,
          season: type === 'tv' ? currentSeason : null,
          episode: type === 'tv' ? currentEpisode : null,
        });
      }
      postPlayerEvent('play');
    },
    onPlaying: event => {
      if (event.currentTarget !== video.current) return;
      stallCount.current = 0;
      setBusy(false);
      setStarted(true);
      playbackStartedRef.current = true;
      sourceTransitionPendingRef.current = false;
      setPlaying(true);
    },
    onWaiting: event => {
      if (event.currentTarget !== video.current) return;
      if (sourceTransitionPendingRef.current) return;
      if (started && !busy && qualityModeRef.current === 'auto') {
        stallCount.current += 1;
        if (stallCount.current >= 2) {
          stallCount.current = 0;
          const engine = hls.current;
          if (engine && engine.levels.length > 1) {
            const current = engine.currentLevel >= 0 ? engine.currentLevel : engine.loadLevel;
            if (current > 0) {
              engine.currentLevel = current - 1;
              lastAdaptiveSwitch.current = Date.now();
            }
          }
        }
      }
    },
    onPause: event => {
      if (event.currentTarget !== video.current) return;
      const v = event.currentTarget;
      setPlaying(false);
      setControlsVisible(true);
      if (telemetryRef.current) {
        void telemetryRef.current.send('pause', {
          position: v.currentTime || 0, duration: v.duration || 0,
          season: type === 'tv' ? currentSeason : null,
          episode: type === 'tv' ? currentEpisode : null,
        });
      }
      postPlayerEvent('pause');
    },
    onSeeked: event => {
      if (event.currentTarget !== video.current) return;
      const v = event.currentTarget;
      lastTelemetryPosition.current = v.currentTime;
      if (telemetryRef.current) {
        void telemetryRef.current.send('seeked', {
          position: v.currentTime, duration: v.duration || 0,
          season: type === 'tv' ? currentSeason : null,
          episode: type === 'tv' ? currentEpisode : null,
        });
      }
      postPlayerEvent('seeked');
    },
    onEnded: event => {
      if (event.currentTarget !== video.current) return;
      const v = event.currentTarget;
      if (telemetryRef.current) {
        void telemetryRef.current.send('ended', {
          position: v.currentTime || 0, duration: v.duration || 0,
          season: type === 'tv' ? currentSeason : null,
          episode: type === 'tv' ? currentEpisode : null,
        });
      }
      postPlayerEvent('ended');
      if (type === 'tv' && nextEpisode && !nextStarted.current) advanceEpisode();
    },
    onClick: event => {
      if (event.currentTarget === video.current) togglePlay();
    },
  };

  const activeHlsTrack = hlsAudioTracks.find(t => t.active);
  const channelText = activeHlsTrack
    ? activeHlsTrack.channelLabel
    : formatChannelLabel(audioCapsRef.current.maxChannels > 2 ? 2 : 2);
  const activeProfileMeta = AUDIO_PROFILES.find(p => p.id === audioProfile) || AUDIO_PROFILES[0];
  const audioModeBadge =
    dspStatus === 'native-fallback'
      ? `${channelText} · Native`
      : `${channelText} · ${activeProfileMeta.shortLabel}`;

  void previousEpisode;

  return (
    <main
      className="player-shell"
      style={{ '--accent': accentCss } as CSSProperties & { '--accent': string }}
      onPointerDown={unlock}
      onPointerMove={() => {
        if (!controlsVisible) setControlsVisible(true);
      }}
    >
      <video
        key={`deck-a-${videoKey}`}
        ref={node => {
          const previous = videoDeckA.current;
          videoDeckA.current = node;
          if (node && activeDeckId === 0) video.current = node;
          else if (!node && activeDeckId === 0 && video.current === previous) video.current = null;
        }}
        className={`video ${activeDeckId === 0 ? 'video-active' : 'video-standby'}`}
        playsInline
        autoPlay
        preload="auto"
        {...videoEvents}
      />
      <video
        key={`deck-b-${videoKey}`}
        ref={node => {
          const previous = videoDeckB.current;
          videoDeckB.current = node;
          if (node && activeDeckId === 1) video.current = node;
          else if (!node && activeDeckId === 1 && video.current === previous) video.current = null;
        }}
        className={`video ${activeDeckId === 1 ? 'video-active' : 'video-standby'}`}
        playsInline
        autoPlay
        preload="auto"
        {...videoEvents}
      />

      <div className={started && playing && !controlsVisible && !nextVisible ? 'shade shade-clear' : 'shade'} />

      {!started && !errorMessage && (
        <div className="preplay">
          {meta.poster && <img className="poster" src={meta.poster} alt="" />}
          <div className="preplay-copy">
            <span className="eyebrow">
              {type === 'tv' ? `SEASON ${currentSeason} · EPISODE ${currentEpisode}` : 'NOW PLAYING'}
            </span>
            <h1>
              {title}
              {type === 'tv' && meta.episodeTitle && <small>{meta.episodeTitle}</small>}
            </h1>
            <p>{summary || 'Your entertainment is getting ready.'}</p>
          </div>
        </div>
      )}

      {overlayMounted && started && !busy && (
        <div className={'paused-overlay ' + (playing ? 'is-leaving' : '')}>
          <PausedExperience
            type={type}
            title={title}
            platform={brand}
            year={meta.year || ''}
            genre={meta.genre || ''}
            rating={meta.rating || ''}
            seasons={meta.numberOfSeasons}
            totalEpisodes={meta.numberOfEpisodes}
            overview={type === 'tv' ? meta.overview : summary}
            cast={meta.cast || []}
            poster={meta.poster}
            tmdbId={id}
            season={currentSeason}
            episode={currentEpisode}
            tmdbToken={tmdbToken}
            sources={sources}
            subtitles={subs}
            activeSource={active}
            activeSubtitle={subIndex}
            quality={quality}
            playbackResolution={playbackResolution}
            hlsLevels={(hls.current?.levels || []).map((l, i) => ({ width: l.width, height: l.height, index: i }))}
            watchlistAvailable={!!watchlistConfig}
            watchlistState={watchlistState}
            onWatchlist={addToWatchlist}
            onResume={togglePlay}
            onQuality={handleQualitySelect}
            onLanguage={changeLanguage}
            onSubtitle={setSubIndex}
            onEpisode={ep => loadEpisode({ season: ep.season_number, episode: ep.episode_number, name: ep.name })}
          />
        </div>
      )}

      {!busy && !errorMessage && controlsVisible && (
        <header className="topbar">
          <div className="brand">
            <span className={brand === 'Disney' ? 'brand-mark disney-mark' : 'brand-mark'}>{brandMark}</span>
            {brand}
          </div>
          <div className="media-title">{title}</div>
        </header>
      )}

      {sourceFallbackNotice && (
        <div className="source-fallback-notice" role="status" aria-live="polite">
          {sourceFallbackNotice}
        </div>
      )}

      {busy && (
        <div className="center-state loading-state">
          <LoaderCircle className="spin" size={38} />
          <span>{slowMessage ? 'Still preparing playback…' : 'Preparing your experience'}</span>
          <button className="loading-exit" onClick={exit}>
            <LogOut size={17} /> Exit
          </button>
        </div>
      )}

      {errorMessage && !busy && (
        <div className="center-state error">
          <span>{errorMessage}</span>
          <button className="loading-exit" onClick={exit}>
            <LogOut size={17} /> Exit
          </button>
        </div>
      )}

      {nextVisible && nextEpisode && (
        <button className="next-episode" onClick={advanceEpisode}>
          <span>Next Episode</span>
          <small>
            S{nextEpisode.season} · E{nextEpisode.episode} · {nextSeconds}s
          </small>
          <i style={{ width: ((15 - nextSeconds) / 15) * 100 + '%' }} />
        </button>
      )}

      {!busy && activeDockMenu === 'sound' && (
        <div className="menu sound-menu" role="dialog" aria-label="Sound Type">
          <h3>Sound Type</h3>
          <div className="language-list">
            {hlsAudioTracks.length > 0 ? (
              hlsAudioTracks.map(track => (
                <button
                  key={`${track.index}-${track.name}`}
                  type="button"
                  className={track.active ? 'selected' : ''}
                  onClick={() => selectHlsAudioTrack(track.index)}
                >
                  <span className="dock-menu-copy">
                    <strong>
                      {track.lang ? languageDisplayName(track.lang) : track.name} · {track.channelLabel}
                    </strong>
                    <small>
                      {track.name} · {track.codec.toUpperCase()}
                      {track.bitrate ? ` · ${Math.round(track.bitrate / 1000)} kbps` : ''}
                      {!track.supported ? ' · Device unsupported' : ''}
                    </small>
                  </span>
                  {track.active && <Check size={16} />}
                </button>
              ))
            ) : (
              <div className="dock-menu-empty">
                {source
                  ? `${languageDisplayName(source.languageCode)} · ${channelText} default stream audio`
                  : 'Default stream audio active'}
              </div>
            )}
          </div>
        </div>
      )}

      {!busy && activeDockMenu === 'audioMode' && (
        <div className="menu audio-mode-menu" role="dialog" aria-label="Audio Mode">
          <h3>Audio Mode</h3>
          <div className="language-list">
            {AUDIO_PROFILES.map(profile => {
              const selected = audioProfile === profile.id;
              return (
                <button
                  key={profile.id}
                  type="button"
                  className={selected ? 'selected' : ''}
                  onClick={() => selectAudioProfile(profile.id)}
                >
                  <span className="dock-menu-copy">
                    <strong>{profile.label}</strong>
                    <small>{profile.description}</small>
                  </span>
                  {selected && <Check size={16} />}
                </button>
              );
            })}
          </div>
          {dspStatus === 'native-fallback' && (
            <p className="dock-menu-note">Native pass-through active (stream restricts CORS DSP).</p>
          )}
        </div>
      )}

      {!busy && (
        <div className={'control-dock ' + (controlsVisible || activeDockMenu ? 'visible' : '')}>
          <div className="timeline">
            <span>{fmt(clock)}</span>
            <input
              aria-label="Seek"
              type="range"
              min="0"
              max={duration || 100}
              value={Math.min(clock, duration || 100)}
              onChange={e => {
                if (video.current) video.current.currentTime = Number(e.target.value);
              }}
            />
            <span>{fmt(duration)}</span>
          </div>
          <div className="control-row">
            <div className="control-group">
              <button aria-label={playing ? 'Pause' : 'Play'} onClick={togglePlay}>
                {playing ? <Pause /> : <Play />}
              </button>
              <button aria-label="Volume down" onClick={() => setVolume(v => Math.max(0, +(v - 0.1).toFixed(2)))}>
                <VolumeX />
              </button>
              <button
                aria-label="Sound type and audio tracks"
                aria-expanded={activeDockMenu === 'sound'}
                className={activeDockMenu === 'sound' ? 'dock-active' : ''}
                onClick={() => {
                  unlock();
                  setActiveDockMenu(prev => (prev === 'sound' ? null : 'sound'));
                }}
              >
                <AudioLines />
              </button>
              <button aria-label="Volume up" onClick={() => setVolume(v => Math.min(1, +(v + 0.1).toFixed(2)))}>
                <Volume2 />
              </button>
            </div>
            <div className="control-group">
              <button
                type="button"
                aria-label={`Audio mode: ${activeProfileMeta.label}`}
                aria-expanded={activeDockMenu === 'audioMode'}
                className={'audio-mode-trigger' + (activeDockMenu === 'audioMode' ? ' dock-active' : '')}
                onClick={() => {
                  unlock();
                  setActiveDockMenu(prev => (prev === 'audioMode' ? null : 'audioMode'));
                }}
              >
                <SlidersHorizontal />
                <span className="audio-mode-badge">{audioModeBadge}</span>
              </button>
              <button aria-label="Exit player" onClick={exit}>
                <LogOut />
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}
