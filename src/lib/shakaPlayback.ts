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
    abr: {
      enabled: true,
      defaultBandwidthEstimate: Math.max(300_000, estimatedBandwidth),
      bandwidthDowngradeTarget: 0.85,
      bandwidthUpgradeTarget: 0.95,
      switchInterval: 8,
    },
    streaming: {
      // A little more buffer on mobile absorbs short cellular throughput dips.
      bufferingGoal: mobile ? 20 : 12,
      rebufferingGoal: mobile ? 2.5 : 1.5,
      bufferBehind: mobile ? 15 : 10,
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
