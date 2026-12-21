import type { StreamSource } from '../types';
import { isEnglishCode } from './language';

type NativeAudioTrack = {
  language?: string;
  enabled: boolean;
  id?: string;
  label?: string;
};

type NativeAudioTrackList = {
  length: number;
  [index: number]: NativeAudioTrack;
  addEventListener?: (type: string, listener: EventListener) => void;
  removeEventListener?: (type: string, listener: EventListener) => void;
};

type MediaCapabilitiesLike = {
  decodingInfo?: (configuration: {
    type: 'file';
    video: { contentType: string; width: number; height: number; bitrate: number; framerate: number };
    audio?: { contentType: string; channels: string; bitrate: number; samplerate: number };
  }) => Promise<{ supported: boolean; smooth: boolean; powerEfficient: boolean }>;
};

function selectPreferredAudioTrack(video: HTMLVideoElement): void {
  const tracks = (video as HTMLVideoElement & { audioTracks?: NativeAudioTrackList }).audioTracks;
  if (!tracks?.length) {
    console.info('[Lumina MP4] Browser does not expose native audio-track selection; retaining the browser-selected track.');
    return;
  }

  let selected = -1;
  for (let index = 0; index < tracks.length; index += 1) {
    if (String(tracks[index].language || '').toLowerCase().startsWith('en') ||
        isEnglishCode(tracks[index].language || tracks[index].label || '')) {
      selected = index;
      break;
    }
    if (selected < 0 && tracks[index].enabled) selected = index;
  }
  if (selected < 0) selected = 0;

  for (let index = 0; index < tracks.length; index += 1) {
    tracks[index].enabled = index === selected;
  }

  console.info('[Lumina MP4] Audio tracks discovered', Array.from({ length: tracks.length }, (_, index) => ({
    index,
    id: tracks[index].id,
    language: tracks[index].language,
    label: tracks[index].label,
    enabled: tracks[index].enabled,
  })), 'selected:', selected);
}

function describeMediaError(video: HTMLVideoElement): string {
  const mediaError = video.error;
  if (!mediaError) return 'MP4 playback failed without a browser MediaError detail.';
  const names: Record<number, string> = {
    1: 'MEDIA_ERR_ABORTED',
    2: 'MEDIA_ERR_NETWORK',
    3: 'MEDIA_ERR_DECODE',
    4: 'MEDIA_ERR_SRC_NOT_SUPPORTED',
  };
  return `MP4 ${names[mediaError.code] || 'MEDIA_ERROR'} (${mediaError.code}): ${mediaError.message || 'No additional browser detail'}`;
}

/**
 * Dedicated MP4/M4V playback controller.
 *
 * The browser's native MP4 pipeline remains the decoder because it provides
 * the broadest hardware-accelerated playback and lowest startup latency.
 * This controller adds MP4-specific capability hints, audio-track selection,
 * audio-route enforcement and diagnostics without inserting a costly
 * demux/re-mux stage or downloading the file before playback.
 */
export function attachMp4Playback(
  video: HTMLVideoElement,
  source: StreamSource,
  playbackUrl: string,
  onFatal: (message: string) => void,
): () => void {
  let disposed = false;
  let fatalReported = false;

  const restoreNativeAudio = () => {
    if (disposed) return;
    // Keep playback on the browser's native audio output. Optional DSP is
    // managed separately and must never be required for MP4 sound.
    video.defaultMuted = false;
    video.muted = false;
    if (video.volume <= 0) video.volume = 1;
  };

  const onMetadata = () => {
    restoreNativeAudio();
    selectPreferredAudioTrack(video);
    console.info('[Lumina MP4] Metadata ready', {
      source: source.serverName || source.title,
      url: playbackUrl,
      mimeType: source.mimeType || 'not supplied',
      duration: Number.isFinite(video.duration) ? video.duration : 'unknown',
      videoWidth: video.videoWidth,
      videoHeight: video.videoHeight,
      audioTrackCount: (video as HTMLVideoElement & { audioTracks?: NativeAudioTrackList }).audioTracks?.length ?? 'not exposed',
      muted: video.muted,
      volume: video.volume,
      readyState: video.readyState,
      networkState: video.networkState,
    });
  };

  const onCanPlay = () => {
    restoreNativeAudio();
    selectPreferredAudioTrack(video);
    console.info('[Lumina MP4] Browser reports playable media', {
      readyState: video.readyState,
      bufferedRanges: video.buffered.length,
      muted: video.muted,
      volume: video.volume,
    });
  };

  const onPlaying = () => {
    restoreNativeAudio();
    console.info('[Lumina MP4] Playback active', {
      currentTime: video.currentTime,
      muted: video.muted,
      volume: video.volume,
      audioTrackCount: (video as HTMLVideoElement & { audioTracks?: NativeAudioTrackList }).audioTracks?.length ?? 'not exposed',
    });
  };

  const onError = () => {
    if (disposed || fatalReported) return;
    fatalReported = true;
    const detail = describeMediaError(video);
    console.error('[Lumina MP4] Playback error', detail, {
      source: source.serverName || source.title,
      mimeType: source.mimeType,
      url: playbackUrl,
      readyState: video.readyState,
      networkState: video.networkState,
    });
    onFatal(detail);
  };

  video.addEventListener('loadedmetadata', onMetadata);
  video.addEventListener('loadeddata', restoreNativeAudio);
  video.addEventListener('canplay', onCanPlay);
  video.addEventListener('playing', onPlaying);
  video.addEventListener('error', onError);
  video.addEventListener('volumechange', restoreNativeAudio);

  video.preload = 'auto';
  video.defaultMuted = false;
  video.muted = false;
  video.src = playbackUrl;
  video.load();

  // Capability reporting is deliberately asynchronous and never blocks the
  // first playable frame. The browser still makes the final decode decision.
  const capabilities = navigator as Navigator & { mediaCapabilities?: MediaCapabilitiesLike };
  if (source.mimeType && capabilities.mediaCapabilities?.decodingInfo) {
    void capabilities.mediaCapabilities.decodingInfo({
      type: 'file',
      video: {
        contentType: source.mimeType,
        width: 1920,
        height: 1080,
        bitrate: 8_000_000,
        framerate: 24,
      },
    }).then(result => {
      if (!disposed) console.info('[Lumina MP4] Browser media capability estimate', result);
    }).catch(reason => {
      if (!disposed) console.debug('[Lumina MP4] Media capability estimate unavailable', reason);
    });
  } else {
    const canPlay = source.mimeType ? video.canPlayType(source.mimeType) : 'unknown';
    console.info('[Lumina MP4] MIME capability hint', {
      mimeType: source.mimeType || 'not supplied',
      canPlayType: canPlay || 'not supported',
      note: 'This is a browser hint, not proof that every embedded codec is supported.',
    });
  }

  return () => {
    if (disposed) return;
    disposed = true;
    video.removeEventListener('loadedmetadata', onMetadata);
    video.removeEventListener('loadeddata', restoreNativeAudio);
    video.removeEventListener('canplay', onCanPlay);
    video.removeEventListener('playing', onPlaying);
    video.removeEventListener('error', onError);
    video.removeEventListener('volumechange', restoreNativeAudio);
  };
}
