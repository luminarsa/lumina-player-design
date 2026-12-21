import shaka from 'shaka-player';
import type { StreamSource } from '../types';
import { normalizeLanguageCode } from './language';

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
  onError: (message: string) => void,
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
    preferredAudioLanguage: 'en',
    streaming: {
      bufferingGoal: 12,
      rebufferingGoal: 1,
      bufferBehind: 10,
    },
  });
  applyRequestHeaders(player, source.headers);
  player.addEventListener('error', event => {
    const detail = (event as Event & { detail?: { message?: string; code?: number } }).detail;
    onError(detail?.message || (detail?.code ? `Shaka error ${detail.code}` : 'Shaka playback error'));
  });

  try {
    await player.load(source.url);
    const variants = player.getVariantTracks();
    const declaredLanguages = [...new Set(
      variants.map(track => normalizeLanguageCode(track.language)).filter(code => code !== 'und')
    )];
    if (declaredLanguages.length && !declaredLanguages.includes('en')) {
      throw new Error('This source does not expose an English audio track');
    }
    // preferredAudioLanguage is configured before load so Shaka chooses English
    // during variant selection without forcing a specific video rendition.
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
