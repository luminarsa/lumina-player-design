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
  player.configure({
    abr: { enabled: true },
    streaming: {
      bufferingGoal: 12,
      rebufferingGoal: 1,
      bufferBehind: 10,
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
