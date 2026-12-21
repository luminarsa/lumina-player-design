import * as dashjs from 'dashjs';
import type { StreamSource } from '../types';

const BLOCKED_HEADERS = new Set([
  'accept-encoding', 'access-control-request-headers', 'access-control-request-method',
  'connection', 'content-length', 'cookie', 'cookie2', 'host', 'origin', 'referer',
  'transfer-encoding', 'user-agent',
]);

/**
 * DASH playback through dash.js + Media Source Extensions.
 * DASH.js handles MPD parsing, segment requests, buffering and adaptive bitrate.
 * It does not proxy media or transcode streams.
 */
export function attachDashPlayback(
  video: HTMLVideoElement,
  source: StreamSource,
  onFatal: (message: string) => void,
): any {
  const player = dashjs.MediaPlayer().create();
  let disposed = false;
  let failureReported = false;

  const headers = Object.entries(source.headers || {}).filter(([name, value]) => {
    const lower = name.toLowerCase();
    return Boolean(value) && !BLOCKED_HEADERS.has(lower) &&
      !lower.startsWith('sec-') && !lower.startsWith('proxy-');
  });

  // RequestModifier applies permitted MSA headers to MPD, initialization and
  // media-segment requests. Browser-controlled headers still require an MSA
  // proxy URL; the caller chooses that URL before this engine is initialized.
  if (headers.length) {
    player.extend('RequestModifier', () => ({
      modifyRequestHeader(xhr: XMLHttpRequest) {
        for (const [name, value] of headers) {
          try { xhr.setRequestHeader(name, String(value)); } catch { /* browser-managed header */ }
        }
        return xhr;
      },
      modifyRequestURL(url: string) { return url; },
    }), true);
  }

  const events = dashjs.MediaPlayer.events;
  player.on(events.STREAM_INITIALIZED, () => {
    if (disposed) return;
    try {
      const tracks = player.getTracksFor('audio') || [];
      if (tracks.length) {
        const english = tracks.find((track: any) =>
          /^en(?:[-_]|$)/i.test(String(track.lang || track.language || '')) ||
          /english/i.test(String(track.labels?.[0]?.text || track.label || track.name || ''))
        );
        const chosen = english || player.getCurrentTrackFor('audio') || tracks[0];
        if (chosen) player.setCurrentTrack(chosen);
      }
      console.info('[Lumina DASH] Stream initialized', {
        source: source.serverName || source.title,
        audioTrackCount: tracks.length,
        selectedAudio: player.getCurrentTrackFor('audio')?.lang || 'browser/default',
        permittedHeaderCount: headers.length,
      });
    } catch (reason) {
      console.warn('[Lumina DASH] Audio-track inspection unavailable; keeping DASH default track.', reason);
    }
  });

  player.on(events.ERROR, (event: any) => {
    if (disposed) return;
    console.error('[Lumina DASH] Engine error', event);
    // dash.js emits non-fatal errors while retrying. Let its retry logic run;
    // terminal media failures are surfaced by the video element's error event.
  });

  const onVideoError = () => {
    if (disposed || failureReported) return;
    failureReported = true;
    const error = video.error;
    const detail = error
      ? `DASH playback failed (MediaError ${error.code}): ${error.message || 'The browser could not decode or load the stream'}`
      : 'DASH playback failed: the browser could not load the stream';
    onFatal(detail);
  };

  video.addEventListener('error', onVideoError);
  video.preload = 'auto';
  video.defaultMuted = false;
  video.muted = false;
  player.initialize(video, source.url, false);
  console.info('[Lumina DASH] Engine attached', {
    source: source.serverName || source.title,
    mimeType: source.mimeType || 'not supplied',
    url: source.url,
    permittedHeaderCount: headers.length,
  });

  return {
    reset() {
      if (disposed) return;
      disposed = true;
      video.removeEventListener('error', onVideoError);
      player.reset();
    },
  };
}
