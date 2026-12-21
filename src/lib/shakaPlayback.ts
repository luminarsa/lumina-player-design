import shaka from 'shaka-player';
import type { StreamSource } from '../types';

export type ShakaPlayerInstance = shaka.Player;

const BROWSER_MANAGED_HEADERS = new Set([
  'accept-encoding', 'access-control-request-headers', 'access-control-request-method',
  'connection', 'content-length', 'cookie', 'cookie2', 'host', 'origin',
  'referer', 'sec-fetch-dest', 'sec-fetch-mode', 'sec-fetch-site',
  'transfer-encoding', 'user-agent',
]);

let polyfillsInstalled = false;

function applyRequestHeaders(player: shaka.Player, headers?: Record<string, string>): void {
  if (!headers) return;
  player.getNetworkingEngine()?.registerRequestFilter((_type, request) => {
    for (const [rawName, rawValue] of Object.entries(headers)) {
      const name = rawName.trim();
      const lower = name.toLowerCase();
      const value = String(rawValue ?? '').trim();
      if (!name || !value || BROWSER_MANAGED_HEADERS.has(lower) ||
          lower.startsWith('sec-') || lower.startsWith('proxy-')) continue;
      request.headers[name] = value;
    }
  });
}

/**
 * Creates and loads Shaka without adding Shaka's UI. Lumina continues to own
 * the controls and layout. Media bytes are requested directly by the browser
 * from the provider URL; this module never proxies or relays media.
 */
export async function loadWithShaka(
  video: HTMLVideoElement,
  source: StreamSource,
  onError: (message: string, fatal?: boolean) => void,
): Promise<shaka.Player> {
  if (!polyfillsInstalled) {
    shaka.polyfill.installAll();
    polyfillsInstalled = true;
  }
  if (!shaka.Player.isBrowserSupported()) {
    throw new Error('Shaka Player is not supported by this browser');
  }

  const player = new shaka.Player(video);
  const connection = (navigator as Navigator & {
    connection?: { downlink?: number; effectiveType?: string; saveData?: boolean };
  }).connection;
  const mobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
  let estimatedBandwidth = Number(connection?.downlink || 0) * 700_000;
  const effectiveType = String(connection?.effectiveType || '').toLowerCase();
  if (effectiveType === 'slow-2g') estimatedBandwidth = Math.min(estimatedBandwidth || 350_000, 350_000);
  else if (effectiveType === '2g') estimatedBandwidth = Math.min(estimatedBandwidth || 700_000, 700_000);
  else if (effectiveType === '3g') estimatedBandwidth = Math.min(estimatedBandwidth || 1_800_000, 1_800_000);
  else if (!estimatedBandwidth) estimatedBandwidth = mobile ? 2_500_000 : 5_000_000;
  if (connection?.saveData) estimatedBandwidth = Math.min(estimatedBandwidth, 1_500_000);
  player.configure({
    preferredAudioLanguage: 'en',
    abr: {
      enabled: true,
      defaultBandwidthEstimate: Math.max(300_000, estimatedBandwidth),
      // Step down early when measured throughput is close to the selected variant.
      bandwidthDowngradeTarget: 0.95,
      bandwidthUpgradeTarget: 0.92,
      switchInterval: 4,
    },
    streaming: {
      // Keep a substantial forward buffer to absorb mobile network jitter.
      bufferingGoal: mobile ? 35 : 30,
      rebufferingGoal: mobile ? 7 : 6,
      bufferBehind: mobile ? 30 : 20,
      stallEnabled: true,
      stallThreshold: 1.5,
      stallSkip: 0.1,
      gapDetectionThreshold: 0.5,
    },
  });
  applyRequestHeaders(player, source.headers);
  player.addEventListener('error', event => {
    const detail = (event as Event & { detail?: { message?: string; code?: number; category?: number; severity?: number; data?: unknown[] } }).detail;
    const code = detail?.code ? `Shaka error ${detail.code}` : 'Shaka playback error';
    const category = detail?.category !== undefined ? ` (category ${detail.category})` : '';
    const extra = detail?.data?.length ? ` — ${String(detail.data[0]).slice(0, 180)}` : '';
    // Shaka severity 2 is CRITICAL. Recoverable errors should not cause
    // needless source switching while the current stream can still play.
    const fatal = detail?.severity === undefined || detail.severity === 2;
    onError((detail?.message || code) + category + extra, fatal);
  });

  try {
    await player.load(source.url);
    // Some manifests expose multiple variants, including video-only variants.
    // Ensure the active variant actually carries an audio stream whenever one
    // is available, preferring English without excluding other languages.
    const variants = player.getVariantTracks();
    const withAudio = variants.filter(track => track.audioId !== null && track.audioId !== undefined);
    if (withAudio.length && !variants.some(track => track.active && track.audioId !== null && track.audioId !== undefined)) {
      const preferred = withAudio.find(track => String(track.language || '').toLowerCase().startsWith('en')) || withAudio[0];
      player.selectVariantTrack(preferred, true);
    }
    return player;
  } catch (error) {
    await player.destroy();
    throw error;
  }
}

export function isDashSource(url: string, mimeType?: string, sourceType?: string): boolean {
  const declared = `${mimeType || ''} ${sourceType || ''}`.toLowerCase();
  if (declared.includes('dash') || declared.includes('application/dash+xml')) return true;
  try {
    return /\.mpd$/i.test(new URL(url, window.location.href).pathname);
  } catch {
    return /\.mpd(?:[?#]|$)/i.test(url);
  }
}
