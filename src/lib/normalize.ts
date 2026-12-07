import type { AggregatorResponse } from './api';
import type { StreamSource, SubtitleTrack } from '../types';
import { normalizeQualityLabel, qualityRank } from './quality';

const str = (value: unknown, fallback = '') =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : fallback;

function absolute(value: string, base: string) {
  try { return new URL(value, base).toString(); } catch { return value; }
}

function languageCode(value: unknown): string {
  const raw = str(value).trim().toLowerCase().replace(/_/g, '-');
  const aliases: Record<string, string> = {
    english: 'en', eng: 'en', spanish: 'es', french: 'fr',
    german: 'de', hindi: 'hi', japanese: 'ja', korean: 'ko',
    arabic: 'ar', portuguese: 'pt', chinese: 'zh'
  };
  return aliases[raw] || raw.split('-')[0] || 'und';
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
    metadata?.width && metadata?.height ? `${metadata.width}x${metadata.height}` : undefined,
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
    resolver?.label, resolver?.engine_tag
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
  const details = track?.url_details || {};
  const url = str(details.proxy_url || track?.url || track?.link || track?.file);
  if (!url) return null;
  const language = str(track?.language_name || track?.language || track?.lang || track?.language_code, 'Unknown');
  return {
    id: str(track?.id, 'subtitle-' + index),
    url: absolute(url, base),
    label: str(track?.label || track?.name || language, 'Subtitle ' + (index + 1)),
    language,
    languageCode: languageCode(track?.language_code || language),
    format: str(track?.format || track?.type || track?.metadata?.format)
  };
}

export function normalizePayload(payload: AggregatorResponse, base: string): {
  streams: StreamSource[];
  subtitles: SubtitleTrack[];
} {
  const streams: StreamSource[] = [];
  const subtitleRows: any[] = [
    ...(Array.isArray(payload.subtitles) ? payload.subtitles : []),
    ...(Array.isArray(payload.global_subtitles) ? payload.global_subtitles : []),
    ...(Array.isArray(payload.english_subtitles) ? payload.english_subtitles : [])
  ];

  for (const resolver of payload.results || []) {
    if (Array.isArray(resolver.subtitles)) subtitleRows.push(...resolver.subtitles);
    if (resolver.success === false) continue;

    for (const [index, variant] of (Array.isArray(resolver.variants) ? resolver.variants : []).entries()) {
      if (!variant || typeof variant !== 'object') continue;
      const details = variant.url_details || {};
      const rawCandidates: string[] = Array.isArray(details.playback_candidates)
        ? details.playback_candidates.map(candidateUrl).filter(Boolean)
        : [];
      const original = str(variant.url || details.original_url || details.upstream_url).trim();
      const proxy = str(details.proxy_url).trim();
      const urlKind = str(details.url_kind || variant.url_kind).toLowerCase();
      // Direct file resolvers (including x8rr/VidLink) must not be silently
      // replaced by an empty proxy placeholder. Proxy candidates remain fallbacks.
      const orderedUrls: unknown[] = urlKind === 'direct'
        ? [details.original_url, details.upstream_url, variant.url, ...rawCandidates, details.proxy_url]
        : [...rawCandidates, details.proxy_url, variant.url, details.original_url, details.upstream_url];
      const selected = orderedUrls.map((value: unknown) => str(value).trim()).find((value: string) => /^https?:\/\//i.test(value));
      const url = selected ? absolute(selected, base) : (original ? absolute(original, base) : '');
      if (!/^https?:\/\//i.test(url)) continue;
      const fallbackUrl = orderedUrls.map(value => str(value).trim())
        .find((value: string) => /^https?:\/\//i.test(value) && absolute(value, base) !== url) || '';

      const language = str(variant.language_name || variant.language || variant.language_code, 'Unknown');
      const multiLanguages = Array.isArray(variant.multi_languages)
        ? variant.multi_languages.map((value: unknown) => languageCode(value))
        : [];
      const audioTracks = Array.isArray(variant.audio_tracks) ? variant.audio_tracks : [];
      const dubs = Array.isArray(resolver.dubs) ? resolver.dubs : [];
      const languages = [...new Set([
        languageCode(variant.language_code || language),
        ...multiLanguages,
        ...audioTracks.map((track: any) => languageCode(track?.language_code || track?.language || track?.lang)),
        ...dubs.map((dub: any) => languageCode(dub?.language_code || dub?.language || dub?.lang))
      ].filter(code => code !== 'und'))];

      if (Array.isArray(variant.available_subtitles)) subtitleRows.push(...variant.available_subtitles);
      else if (Array.isArray(variant.subtitles)) subtitleRows.push(...variant.subtitles);

      const declaredType = str(variant.type || variant.format || resolver.format || details.format, 'unknown').toLowerCase();
      const sourceType = declaredType === 'file' && /\.mp4(?:[?#]|$)/i.test(url) ? 'mp4' : declaredType;
      const metadataHeaders = variant.metadata?.request_headers || variant.metadata?.headers || resolver.metadata?.request_headers;
      streams.push({
        id: str(resolver.id, str(resolver.resolve_engine, 'resolver')) + '-' + index + '-' + streams.length,
        resolverId: str(resolver.id || resolver.resolve_engine),
        url,
        fallbackUrl: fallbackUrl ? absolute(fallbackUrl, base) : '',
        candidateUrls: [...new Set([url, ...rawCandidates.map((value: string) => absolute(value, base)), proxy ? absolute(proxy, base) : ''].filter(Boolean))],
        title: str(resolver.label || resolver.engine_tag || resolver.resolve_engine, 'Source'),
        language,
        languageCode: languageCode(variant.language_code || language),
        availableLanguages: languages,
        quality: qualityLabel(variant, resolver),
        advertisedQuality: qualityLabel(variant, resolver),
        sourceType,
        urlKind,
        mimeType: /mpegurl|m3u8/i.test(sourceType) ? 'application/vnd.apple.mpegurl' :
          /mp4/i.test(sourceType) ? 'video/mp4' : str(variant.mime_type || variant.mimeType),
        headers: metadataHeaders && typeof metadataHeaders === 'object' ? metadataHeaders : undefined
      });
    }
  }

  const unique = new Map<string, SubtitleTrack>();
  subtitleRows.forEach((track, index) => {
    const normalized = normalizeSubtitle(track, index, base);
    if (normalized) unique.set(normalized.url + '|' + normalized.languageCode, normalized);
  });

  return { streams, subtitles: [...unique.values()] };
}
