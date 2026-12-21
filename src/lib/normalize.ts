import type { AggregatorResponse } from './api';
import type { StreamSource, SubtitleTrack } from '../types';
import {
  detectLanguageFromHint,
  isEnglishCode,
  languageDisplayName,
  normalizeLanguageCode
} from './language';
import { normalizeQualityLabel, qualityRank } from './quality';

const str = (value: unknown, fallback = '') =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;

function absolute(value: string, base: string) {
  try { return new URL(value, base).toString(); } catch { return value; }
}

function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

export function isHlsUrl(url: string, mimeType?: string, sourceType?: string): boolean {
  if (/mpegurl|m3u8|hls/i.test(sourceType || '') || /mpegurl/i.test(mimeType || '')) return true;
  return /\.m3u8(?:[?#&\s]|$)/i.test(url) || /\.m3u8(?:[?#&\s]|$)/i.test(safeDecode(url));
}

export function isMp4Url(url: string, mimeType?: string, sourceType?: string): boolean {
  if (/mp4/i.test(sourceType || '') || /mp4/i.test(mimeType || '')) return true;
  return /\.mp4(?:[?#&\s]|$)/i.test(url) || /\.mp4(?:[?#&\s]|$)/i.test(safeDecode(url));
}

export function isWebmUrl(url: string, mimeType?: string, sourceType?: string): boolean {
  if (/webm/i.test(sourceType || '') || /video\/webm/i.test(mimeType || '')) return true;
  return /\.webm(?:[?#&\s]|$)/i.test(url) || /\.webm(?:[?#&\s]|$)/i.test(safeDecode(url));
}

export function isMkvUrl(url: string, mimeType?: string, sourceType?: string): boolean {
  if (/mkv|matroska/i.test(sourceType || '') || /matroska/i.test(mimeType || '')) return true;
  return /\.mkv(?:[?#&\s]|$)/i.test(url) || /\.mkv(?:[?#&\s]|$)/i.test(safeDecode(url));
}

function cleanServerName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return 'Server';
  // Condense verbose NXSHA parenthetical descriptors while preserving distinct server names
  return trimmed.replace(/\s+\[(?:Verified|Ad-Free)\]/gi, '').trim();
}

function qualityLabel(variant: any, resolver: any): string {
  const metadata = variant?.metadata || {};
  const video = variant?.video || metadata?.video || {};
  const details = variant?.url_details || {};
  const candidates = [
    variant?.quality, variant?.resolution, variant?.height, variant?.video_height,
    variant?.video_quality, variant?.quality_label, variant?.resolution_label,
    variant?.width && variant?.height ? `${variant.width}x${variant.height}` : undefined,
    video?.quality, video?.resolution, video?.height, video?.video_height,
    video?.width && video?.height ? `${video.width}x${video.height}` : undefined,
    metadata?.quality, metadata?.resolution, metadata?.height, metadata?.video_height,
    metadata?.video_quality, metadata?.quality_label, metadata?.resolution_label,
    details?.quality, details?.resolution, details?.height,
    resolver?.quality, resolver?.resolution
  ];
  for (const candidate of candidates) {
    const normalized = normalizeQualityLabel(candidate);
    if (normalized) return normalized;
  }

  const hints = [
    variant?.url, details?.original_url, details?.upstream_url,
    variant?.name, variant?.title, variant?.filename,
    metadata?.label
  ].filter((value): value is string => typeof value === 'string').join(' ');
  const rank = qualityRank(hints);
  return rank ? rank + 'p' : 'Unknown';
}

function candidateUrl(candidate: any): string {
  if (typeof candidate === 'string') return candidate.trim();
  if (candidate && typeof candidate === 'object') {
    return str(candidate.url || candidate.proxy_url || candidate.original_url || candidate.src).trim();
  }
  return '';
}

function normalizeSubtitle(track: any, index: number, base: string): SubtitleTrack | null {
  if (!track || typeof track !== 'object') return null;
  const details = track.url_details || {};
  const primaryRaw = str(details.proxy_url || track.url || track.link || track.file).trim();
  if (!primaryRaw) return null;

  const url = absolute(primaryRaw, base);
  const directRaw = str(details.original_url || details.upstream_url || track.url).trim();
  const fallbackUrl = directRaw && absolute(directRaw, base) !== url ? absolute(directRaw, base) : undefined;

  const rawCode = normalizeLanguageCode(track.language_code) !== 'und'
    ? track.language_code
    : (normalizeLanguageCode(track.lang) !== 'und'
      ? track.lang
      : (normalizeLanguageCode(track.language) !== 'und' ? track.language : track.language_name));

  const code = normalizeLanguageCode(rawCode);
  const language = code !== 'und'
    ? languageDisplayName(code)
    : str(track.language_name || track.language || track.lang || track.label, 'Unknown');

  return {
    id: str(track.id, `subtitle-${code}-${index}`),
    url,
    fallbackUrl,
    label: code !== 'und' ? languageDisplayName(code) : str(track.label || track.name || language, `Subtitle ${index + 1}`),
    language,
    languageCode: code,
    format: str(track.format || track.type || track.metadata?.format)
  };
}

function resolveVariantLanguage(variant: any, serverName: string, resolver?: any): {
  code: string;
  name: string;
  available: string[];
} {
  // Check explicit language fields in order of reliability (filtering out codecs like "HEVC")
  const primaryCandidates = [
    variant?.audio_language_code,
    variant?.audio_language,
    variant?.language_code,
    variant?.language,
    variant?.language_name,
    variant?.lang,
    variant?.audio?.language_code,
    variant?.audio?.language,
    variant?.metadata?.audio_language_code,
    variant?.metadata?.audio_language,
    variant?.metadata?.language_code,
    variant?.metadata?.language,
    resolver?.metadata?.audio_language_code,
    resolver?.metadata?.audio_language,
    resolver?.metadata?.language_code,
    resolver?.metadata?.language
  ];
  let primaryCode = 'und';
  for (const candidate of primaryCandidates) {
    const normalized = normalizeLanguageCode(candidate);
    if (normalized !== 'und') {
      primaryCode = normalized;
      break;
    }
  }

  // If null or codec-only (e.g. "HEVC"), check server/provider hints like "VidRock Vega (Kannada)"
  if (primaryCode === 'und') {
    primaryCode = detectLanguageFromHint(serverName);
  }
  if (primaryCode === 'und') {
    primaryCode = detectLanguageFromHint(variant?.metadata?.label);
  }
  if (primaryCode === 'und') {
    primaryCode = detectLanguageFromHint(variant?.metadata?.audio_label || resolver?.metadata?.label);
  }
  if (primaryCode === 'und') {
    primaryCode = detectLanguageFromHint(variant?.label || variant?.title || variant?.name);
  }

  // Missing language metadata is unknown, not English. The player must not
  // guess a language because the source has no explicit language declaration.
  const audioTracks = [
    ...(Array.isArray(variant?.audio_tracks) ? variant.audio_tracks : []),
    ...(Array.isArray(variant?.audio?.tracks) ? variant.audio.tracks : []),
    ...(Array.isArray(variant?.tracks?.audio) ? variant.tracks.audio : []),
    ...(Array.isArray(variant?.metadata?.audio_tracks) ? variant.metadata.audio_tracks : []),
    ...(Array.isArray(variant?.metadata?.audio?.tracks) ? variant.metadata.audio.tracks : []),
    ...(Array.isArray(resolver?.audio_tracks) ? resolver.audio_tracks : []),
    ...(Array.isArray(resolver?.metadata?.audio_tracks) ? resolver.metadata.audio_tracks : [])
  ];
  const trackLanguages = audioTracks
    .map((track: any) => normalizeLanguageCode(track?.language_code || track?.language || track?.lang))
    .filter((code: string) => code !== 'und');

  const available = [...new Set([primaryCode, ...trackLanguages])];
  return {
    code: primaryCode,
    name: languageDisplayName(primaryCode),
    available
  };
}

export function normalizePayload(payload: AggregatorResponse, base: string): {
  streams: StreamSource[];
  subtitles: SubtitleTrack[];
} {
  const streamMap = new Map<string, StreamSource>();
  const subtitleMap = new Map<string, SubtitleTrack>();
  let subSeq = 0;

  const addSubtitleList = (list: unknown) => {
    if (!Array.isArray(list)) return;
    for (const item of list) {
      const normalized = normalizeSubtitle(item, subSeq++, base);
      if (!normalized) continue;
      const key = normalized.url + '|' + normalized.languageCode;
      if (!subtitleMap.has(key)) subtitleMap.set(key, normalized);
    }
  };

  addSubtitleList(payload.subtitles);
  addSubtitleList(payload.global_subtitles);
  addSubtitleList(payload.english_subtitles);

  const processVariant = (variant: any, resolver: any, index: number) => {
    if (!variant || typeof variant !== 'object') return;
    const details = variant.url_details || {};
    const rawCandidates: string[] = Array.isArray(details.playback_candidates)
      ? details.playback_candidates.map(candidateUrl).filter(Boolean)
      : [];
    const original = str(variant.url || details.original_url || details.upstream_url).trim();
    const resolverProxy = str(details.resolver_proxy_url || details.proxy_url).trim();
    const msaProxy = str(details.msa_proxy_url).trim();
    const proxy = resolverProxy || msaProxy;
    const requiresProxy = details.requires_proxy === true || variant.requires_proxy === true;
    const urlKind = str(details.url_kind || variant.url_kind).toLowerCase();

    const orderedUrls: unknown[] = requiresProxy
      ? [resolverProxy, msaProxy, ...rawCandidates, details.original_url, details.upstream_url, variant.url]
      : urlKind === 'direct'
        ? [details.original_url, details.upstream_url, variant.url, ...rawCandidates, resolverProxy, msaProxy]
        : [...rawCandidates, resolverProxy, msaProxy, variant.url, details.original_url, details.upstream_url];

    const selected = orderedUrls
      .map((value: unknown) => str(value).trim())
      .find((value: string) => /^https?:\/\//i.test(value) || value.startsWith('/'));
    const url = selected ? absolute(selected, base) : (original ? absolute(original, base) : '');
    if (!/^https?:\/\//i.test(url)) return;

    const fallbackUrl = orderedUrls
      .map(value => str(value).trim())
      .find((value: string) => (/^https?:\/\//i.test(value) || value.startsWith('/')) && absolute(value, base) !== url) || '';

    addSubtitleList(variant.available_subtitles);
    addSubtitleList(variant.resolver_subtitles);
    addSubtitleList(variant.subtitles);

    const serverName = cleanServerName(str(
      variant.metadata?.source_provider_name ||
      resolver?.label ||
      resolver?.engine_tag ||
      resolver?.resolve_engine,
      'Source'
    ));

    const { code: langCode, name: language, available } = resolveVariantLanguage(variant, serverName, resolver);
    const quality = qualityLabel(variant, resolver);

    const declaredType = str(variant.type || variant.format || resolver?.format || details.format, 'unknown').toLowerCase();
    const sourceType = isMp4Url(url, variant.mime_type || variant.mimeType, declaredType)
      ? 'mp4'
      : isHlsUrl(url, variant.mime_type || variant.mimeType, declaredType)
        ? 'hls'
        : isWebmUrl(url, variant.mime_type || variant.mimeType, declaredType)
          ? 'webm'
          : isMkvUrl(url, variant.mime_type || variant.mimeType, declaredType)
            ? 'mkv'
            : declaredType;

    const dedupeKey = `${url}|${langCode}`;
    const existing = streamMap.get(dedupeKey);
    if (existing) {
      if (qualityRank(quality) > qualityRank(existing.quality)) {
        existing.quality = quality;
        existing.advertisedQuality = quality;
      }
      if (available.length) {
        existing.availableLanguages = [...new Set([...(existing.availableLanguages || []), ...available])];
      }
      return;
    }

    const metadataHeaders = variant.metadata?.request_headers || variant.metadata?.headers || resolver?.metadata?.request_headers;
    const resolverId = str(resolver?.id || resolver?.resolve_engine || 'source');

    streamMap.set(dedupeKey, {
      id: `${resolverId}-${index}-${streamMap.size}`,
      resolverId,
      url,
      directUrl: absolute(str(details.upstream_url || details.original_url || original), base),
      proxyUrl: proxy ? absolute(proxy, base) : (urlKind === 'zxc_proxy' && details.proxy_url ? absolute(str(details.proxy_url), base) : undefined),
      fallbackUrl: fallbackUrl ? absolute(fallbackUrl, base) : '',
      candidateUrls: [...new Set([
        url,
        absolute(str(details.upstream_url || details.original_url || original), base),
        ...rawCandidates.map((value: string) => absolute(value, base)),
        resolverProxy ? absolute(resolverProxy, base) : '',
        msaProxy ? absolute(msaProxy, base) : ''
      ].filter(Boolean))],
      title: serverName,
      serverName,
      language,
      languageCode: langCode,
      availableLanguages: available,
      quality,
      advertisedQuality: quality,
      sourceType,
      urlKind,
      mimeType: sourceType === 'hls'
        ? 'application/vnd.apple.mpegurl'
        : sourceType === 'mp4'
          ? 'video/mp4'
          : sourceType === 'webm'
            ? 'video/webm'
            : sourceType === 'mkv'
              ? 'video/x-matroska'
              : str(variant.mime_type || variant.mimeType),
      headers: metadataHeaders && typeof metadataHeaders === 'object' ? metadataHeaders : undefined
    });
  };

  for (const resolver of payload.results || []) {
    if (!resolver || typeof resolver !== 'object') continue;
    addSubtitleList(resolver.subtitles);
    if (resolver.success === false) continue;
    const variants = Array.isArray(resolver.variants) ? resolver.variants : [];
    for (let i = 0; i < variants.length; i++) {
      processVariant(variants[i], resolver, i);
    }
  }

  // Fallback for payloads that omit `results` and provide top-level `variants` only
  if (streamMap.size === 0 && Array.isArray(payload.variants)) {
    for (let i = 0; i < payload.variants.length; i++) {
      processVariant(payload.variants[i], null, i);
    }
  }

  // Prioritize English first, then highest resolution -> lowest resolution
  const streams = [...streamMap.values()].sort((a, b) =>
    Number(isEnglishCode(b.languageCode)) - Number(isEnglishCode(a.languageCode)) ||
    qualityRank(b.quality) - qualityRank(a.quality) ||
    Number(b.urlKind === 'direct') - Number(a.urlKind === 'direct')
  );

  // Deduplicate subtitles cleanly by language + url while prioritizing English
  const subtitles = [...subtitleMap.values()].sort((a, b) =>
    Number(isEnglishCode(b.languageCode)) - Number(isEnglishCode(a.languageCode)) ||
    a.label.localeCompare(b.label)
  );

  return { streams, subtitles };
}


export function normalizeResolverResult(
  result: any,
  provider: string,
  sequence: number,
  base: string
): { streams: StreamSource[]; subtitles: SubtitleTrack[] } {
  const normalized = normalizePayload(
    { status: 'partial', results: result && typeof result === 'object' ? [result] : [] },
    base
  );
  return {
    streams: normalized.streams.map((stream, index) => ({
      ...stream,
      id: `${provider}-${sequence}-${index}-${stream.id}`,
      resolverId: stream.resolverId || provider,
    })),
    subtitles: normalized.subtitles,
  };
}
