import Hls from 'hls.js';
import type { StreamSource } from '../types';
import { normalizeLanguageCode } from './language';
import { isDashSource, loadWithShaka, type ShakaPlayerInstance } from './shakaPlayback';

export type PlaybackDeckId = 0 | 1;
export type DeckFormat = 'hls' | 'dash' | 'mp4' | 'other';

export interface DeckProbeResult {
  playable: boolean;
  deckId: PlaybackDeckId;
  format: DeckFormat;
  width: number;
  height: number;
  bufferAhead: number;
  duration: number;
  error?: string;
}

export interface DualDeckOptions {
  verificationTimeoutMs?: number;
  stablePlaybackMs?: number;
  minimumBufferSeconds?: number;
  onDeckError?: (deckId: PlaybackDeckId, error: string) => void;
}

interface DeckState {
  video: HTMLVideoElement;
  hls: Hls | null;
  shaka: ShakaPlayerInstance | null;
  source: StreamSource | null;
  generation: number;
  prepared: boolean;
  probe: DeckProbeResult | null;
  languageError: string | null;
}

/**
 * Owns two persistent media elements. The active deck is never reconfigured
 * while a standby source is being loaded or verified.
 *
 * The host UI remains responsible for rendering both elements in the same
 * player surface and showing only the deck returned by activeVideo.
 */
export class DualDeckPlaybackEngine {
  private readonly decks: [DeckState, DeckState];
  private activeId: PlaybackDeckId = 0;
  private readonly timeoutMs: number;
  private readonly stableMs: number;
  private readonly minimumBuffer: number;
  private readonly onDeckError?: DualDeckOptions['onDeckError'];
  private disposed = false;

  constructor(
    first: HTMLVideoElement,
    second: HTMLVideoElement,
    options: DualDeckOptions = {}
  ) {
    this.timeoutMs = options.verificationTimeoutMs ?? 12000;
    this.stableMs = options.stablePlaybackMs ?? 1000;
    this.minimumBuffer = options.minimumBufferSeconds ?? 1.5;
    this.onDeckError = options.onDeckError;
    this.decks = [
      this.makeDeck(first, 0),
      this.makeDeck(second, 1),
    ];
    first.muted = false;
    second.muted = true;
    second.pause();
  }

  get activeVideo(): HTMLVideoElement {
    return this.decks[this.activeId].video;
  }

  get standbyVideo(): HTMLVideoElement {
    return this.decks[this.other(this.activeId)].video;
  }

  get activeDeckId(): PlaybackDeckId {
    return this.activeId;
  }

  get activeSource(): StreamSource | null {
    return this.decks[this.activeId].source;
  }

  get activeHls(): Hls | null {
    return this.decks[this.activeId].hls;
  }

  get activeShaka(): ShakaPlayerInstance | null {
    return this.decks[this.activeId].shaka;
  }

  setActiveHls(hls: Hls | null, source?: StreamSource | null): void {
    const deck = this.decks[this.activeId];
    deck.hls = hls;
    if (source !== undefined) deck.source = source;
  }

  get standbySource(): StreamSource | null {
    return this.decks[this.other(this.activeId)].source;
  }

  private other(id: PlaybackDeckId): PlaybackDeckId {
    return id === 0 ? 1 : 0;
  }

  private makeDeck(video: HTMLVideoElement, id: PlaybackDeckId): DeckState {
    video.playsInline = true;
    video.preload = 'auto';
    return { video, hls: null, shaka: null, source: null, generation: 0, prepared: false, probe: null, languageError: null };
  }

  private formatOf(source: StreamSource): DeckFormat {
    const value = [source.mimeType, source.sourceType].filter(Boolean).join(' ').toLowerCase();
    let pathname = source.url.toLowerCase().split(/[?#]/, 1)[0];
    try {
      pathname = decodeURIComponent(new URL(source.url, window.location.href).pathname).toLowerCase();
    } catch {
      // Retain raw path if URL parsing is unavailable.
    }
    if (isDashSource(source.url, source.mimeType, source.sourceType)) return 'dash';
    if (value.includes('mpegurl') || value.includes('hls') || /\.m3u8$/i.test(pathname)) return 'hls';
    if (value.includes('mp4') || /\.(?:mp4|m4v)$/i.test(pathname)) return 'mp4';
    return 'other';
  }

  private clearDeck(deck: DeckState): void {
    deck.generation += 1;
    deck.hls?.destroy();
    deck.hls = null;
    const previousShaka = deck.shaka;
    deck.shaka = null;
    if (previousShaka) void previousShaka.destroy();
    deck.video.pause();
    deck.video.onerror = null;
    deck.video.removeAttribute('src');
    deck.video.replaceChildren();
    deck.video.removeAttribute('crossorigin');
    deck.video.load();
    deck.source = null;
    deck.prepared = false;
    deck.probe = null;
    deck.languageError = null;
  }

  private attachSource(deck: DeckState, source: StreamSource, standby = true, preferredAudioLanguage = 'en'): void {
    const video = deck.video;
    const generation = deck.generation;
    deck.source = source;
    deck.prepared = false;
    deck.probe = null;
    deck.languageError = null;
    if (standby) {
      video.muted = true;
      video.volume = 0;
    }
    video.preload = 'auto';

    const format = this.formatOf(source);
    video.removeAttribute('crossorigin');
    video.removeAttribute('src');
    video.replaceChildren();
    const shakaMode = import.meta.env.VITE_PLAYBACK_ENGINE !== 'hls';
    if (shakaMode && (format === 'hls' || format === 'dash')) {
      video.removeAttribute('crossorigin');
      void loadWithShaka(video, source, message => {
        if (deck.generation === generation) this.onDeckError?.(this.deckId(deck), message);
      }).then(player => {
        if (deck.generation !== generation || this.disposed) {
          void player.destroy();
          return;
        }
        deck.shaka = player;
      }).catch(error => {
        if (deck.generation !== generation || this.disposed) return;
        this.onDeckError?.(this.deckId(deck), error instanceof Error ? error.message : 'Shaka candidate failed');
        video.dispatchEvent(new Event('error'));
      });
      return;
    }

    if (format === 'hls' && Hls.isSupported()) {
      video.removeAttribute('crossorigin');
      const hls = new Hls({
        enableWorker: true,
        startLevel: -1,
        capLevelToPlayerSize: false,
        maxBufferLength: 20,
        maxMaxBufferLength: 40,
        backBufferLength: 15,
        manifestLoadingTimeOut: 5000,
        fragLoadingTimeOut: 7000,
        xhrSetup: (xhr: XMLHttpRequest) => {
          for (const [name, raw] of Object.entries(source.headers || {})) {
            const lower = name.toLowerCase();
            if (!raw || ['origin', 'referer', 'cookie', 'host', 'user-agent', 'content-length'].includes(lower) ||
                lower.startsWith('sec-') || lower.startsWith('proxy-')) continue;
            try { xhr.setRequestHeader(name, String(raw)); } catch { /* Browser-managed header. */ }
          }
        },
      });
      deck.hls = hls;
      hls.attachMedia(video);
      hls.on(Hls.Events.MEDIA_ATTACHED, () => {
        if (deck.hls === hls) hls.loadSource(source.url);
      });
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        if (deck.hls !== hls) return;
        const levels = hls.levels || [];
        if (levels.length) {
          const ranked = levels.map((level, index) => ({
            index,
            rank: level.height || 0,
            bitrate: level.bitrate || 0,
          }));
          const middle = ranked.filter(level => level.rank >= 1080 && level.rank <= 1440);
          const lower = ranked.filter(level => level.rank > 0 && level.rank < 1080);
          const pool = middle.length ? middle : lower.length ? lower : ranked;
          const preferred = pool.reduce((best, current) =>
            current.rank > best.rank || (current.rank === best.rank && current.bitrate > best.bitrate)
              ? current : best, pool[0]);
          const highest = ranked.reduce((best, current) =>
            current.rank > best.rank || (current.rank === best.rank && current.bitrate > best.bitrate)
              ? current : best, ranked[0]);
          // Begin in the preferred 1080p–1440p band, but retain headroom for
          // HLS.js to adapt upward to 4K when bandwidth and decoding allow it.
          hls.startLevel = preferred.index;
          hls.autoLevelCapping = highest.index;
          hls.loadLevel = preferred.index;
        }
      });
      const chooseAudioTrack = () => {
        if (deck.hls !== hls || !hls.audioTracks?.length) return;
        const target = preferredAudioLanguage.toLowerCase().split('-')[0];
        const match = hls.audioTracks.findIndex(track =>
          normalizeLanguageCode(track.lang) === target
        );
        if (match >= 0) {
          deck.languageError = null;
          hls.audioTrack = match;
        } else if (target === 'en') {
          deck.languageError = 'This source does not expose an English audio track';
        }
      };
      hls.on(Hls.Events.AUDIO_TRACKS_UPDATED, chooseAudioTrack);
      hls.on(Hls.Events.MANIFEST_PARSED, chooseAudioTrack);
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal && deck.hls === hls) {
          this.onDeckError?.(this.deckId(deck), data.details || data.type || 'HLS fatal error');
        }
      });
      return;
    }

    // MP4 uses the browser's native media pipeline with an explicit MIME type.
    if (format === 'mp4') {
      const mediaSource = document.createElement('source');
      mediaSource.src = source.url;
      mediaSource.type = source.mimeType?.toLowerCase().startsWith('video/')
        ? source.mimeType
        : 'video/mp4';
      video.appendChild(mediaSource);
      video.load();
      return;
    }
    // Safari/native-HLS and other browser-native media pipelines.
    video.src = source.url;
    video.load();
  }

  private deckId(deck: DeckState): PlaybackDeckId {
    return deck === this.decks[0] ? 0 : 1;
  }

  /**
   * Configure the currently active deck for initial playback. This is the
   * startup path; standby preparation is reserved for later candidates.
   */
  loadActive(source: StreamSource, position = 0): HTMLVideoElement {
    if (this.disposed) throw new Error('Playback engine has been disposed');
    const deck = this.decks[this.activeId];
    this.clearDeck(deck);
    const video = deck.video;
    const wasMuted = video.muted;
    const volume = video.volume;
    this.attachSource(deck, source, false);
    video.muted = wasMuted;
    video.volume = volume;

    if (position > 0) {
      const restore = () => {
        if (!Number.isFinite(video.duration) || video.duration <= 0) return;
        const target = Math.min(position, Math.max(0, video.duration - 0.25));
        if (Math.abs(video.currentTime - target) > 0.75) {
          try { video.currentTime = target; } catch { /* The host can retry on seekable. */ }
        }
        video.removeEventListener('loadedmetadata', restore);
      };
      video.addEventListener('loadedmetadata', restore);
      video.addEventListener('durationchange', restore);
    }
    return video;
  }

  /**
   * Load and verify a candidate on the inactive deck. The active deck is not
   * paused, muted, sought, or otherwise modified by this operation.
   */
  async prepareStandby(source: StreamSource, position: number, preferredAudioLanguage = 'en', timeoutMs?: number): Promise<DeckProbeResult> {
    if (this.disposed) throw new Error('Playback engine has been disposed');
    const deckId = this.other(this.activeId);
    const deck = this.decks[deckId];
    this.clearDeck(deck);
    const generation = deck.generation;
    this.attachSource(deck, source, true, preferredAudioLanguage);
    const video = deck.video;
    const format = this.formatOf(source);

    const result = await new Promise<DeckProbeResult>(resolve => {
      let settled = false;
      let stableTimer: number | null = null;
      let timeout: number | null = null;

      const bufferAhead = () => {
        for (let i = 0; i < video.buffered.length; i += 1) {
          if (video.currentTime >= video.buffered.start(i) - 0.25 &&
              video.currentTime <= video.buffered.end(i)) {
            return Math.max(0, video.buffered.end(i) - video.currentTime);
          }
        }
        return 0;
      };

      const cleanup = () => {
        if (timeout !== null) window.clearTimeout(timeout);
        if (stableTimer !== null) window.clearTimeout(stableTimer);
        video.removeEventListener('loadedmetadata', onReady);
        video.removeEventListener('canplay', onReady);
        video.removeEventListener('seeked', onReady);
        video.removeEventListener('playing', onPlaying);
        video.removeEventListener('progress', onProgress);
        video.removeEventListener('error', onError);
      };

      const finish = (playable: boolean, error?: string) => {
        if (settled) return;
        settled = true;
        cleanup();
        const probe: DeckProbeResult = {
          playable,
          deckId,
          format,
          width: video.videoWidth,
          height: video.videoHeight,
          bufferAhead: bufferAhead(),
          duration: Number.isFinite(video.duration) ? video.duration : 0,
          ...(error ? { error } : {}),
        };
        if (generation === deck.generation && !this.disposed) {
          deck.probe = probe;
          deck.prepared = playable;
        }
        if (!playable) {
          video.pause();
          this.onDeckError?.(deckId, error || 'Candidate did not become playable');
        }
        resolve(probe);
      };

      const seekAndPlay = () => {
        if (settled || generation !== deck.generation) return;
        if (deck.languageError) {
          finish(false, deck.languageError);
          return;
        }
        if (video.readyState < HTMLMediaElement.HAVE_METADATA) return;
        if (Number.isFinite(video.duration) && video.duration > 0) {
          const target = Math.min(Math.max(0, position), Math.max(0, video.duration - 0.25));
          if (Math.abs(video.currentTime - target) > 0.75 && !video.seeking) {
            try { video.currentTime = target; } catch { /* Wait for native seek readiness. */ }
            return;
          }
        }
        if (video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) {
          void video.play().catch(error => finish(false, error instanceof Error ? error.message : 'Standby play was rejected'));
        }
      };

      const onReady = () => seekAndPlay();
      const onProgress = () => {
        seekAndPlay();
        if (!settled && video.readyState >= HTMLMediaElement.HAVE_FUTURE_DATA) verifyStable();
      };
      const onPlaying = () => verifyStable();
      const onError = () => finish(false, video.error?.message || 'Media element failed to load');

      const verifyStable = () => {
        if (settled || stableTimer !== null || video.paused || video.seeking) return;
        const positionAtCheck = video.currentTime;
        stableTimer = window.setTimeout(() => {
          stableTimer = null;
          if (settled) return;
          const enoughBuffer = bufferAhead() >= this.minimumBuffer;
          const hasVideo = video.videoWidth > 0 && video.videoHeight > 0;
          const advanced = video.currentTime > positionAtCheck + 0.15;
          // Some valid direct MP4/native streams expose little or no buffered
          // range even while decoding. Accept sustained decoded playback as
          // verification instead of rejecting it solely on buffer reporting.
          if (deck.languageError) finish(false, deck.languageError);
          else if (!video.paused && !video.seeking && hasVideo && (enoughBuffer || advanced)) finish(true);
          else if (!video.paused && hasVideo) verifyStable();
        }, this.stableMs);
      };

      video.addEventListener('loadedmetadata', onReady);
      video.addEventListener('canplay', onReady);
      video.addEventListener('seeked', onReady);
      video.addEventListener('playing', onPlaying);
      video.addEventListener('progress', onProgress);
      video.addEventListener('error', onError);
      timeout = window.setTimeout(() => finish(false, 'Standby verification timed out'), Math.max(1, timeoutMs ?? this.timeoutMs));
      seekAndPlay();
    });

    return result;
  }

  /**
   * Promote only a candidate which passed prepareStandby(). Returns the newly
   * active element so the React host can redirect its active-video reference.
   */
  async commitStandby(shouldPlay = true): Promise<HTMLVideoElement> {
    if (this.disposed) throw new Error('Playback engine has been disposed');
    const nextId = this.other(this.activeId);
    const next = this.decks[nextId];
    if (!next.prepared || !next.probe?.playable || !next.source) {
      throw new Error('Cannot promote a standby deck that has not passed playback verification');
    }

    const previous = this.decks[this.activeId];
    const previousVideo = previous.video;
    const nextVideo = next.video;
    const desiredVolume = previousVideo.volume;
    const wasMuted = previousVideo.muted;
    const desiredRate = previousVideo.playbackRate;

    nextVideo.muted = true;
    nextVideo.volume = desiredVolume;
    if (shouldPlay) {
      if (nextVideo.paused) {
        try {
          await nextVideo.play();
        } catch (error) {
          throw new Error(error instanceof Error ? error.message : 'Standby deck could not start');
        }
      }
    } else {
      nextVideo.pause();
    }

    previousVideo.muted = true;
    nextVideo.muted = wasMuted;
    nextVideo.playbackRate = desiredRate;
    this.activeId = nextId;
    return nextVideo;
  }

  /** Dispose the inactive deck after a successful handoff or cancelled probe. */
  clearStandby(): void {
    if (this.disposed) return;
    this.clearDeck(this.decks[this.other(this.activeId)]);
  }

  /** Release both media pipelines and their attached HLS instances. */
  destroy(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.decks.forEach(deck => this.clearDeck(deck));
  }
}
