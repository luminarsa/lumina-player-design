import type { AggregatorResponse } from './api';
import type { StreamSource, SubtitleTrack } from '../types';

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
  const candidates = [
    variant?.quality, variant?.resolution, variant?.height, variant?.video_quality,
    variant?.quality_label, variant?.resolution_label,
    video?.quality, video?.resolution, video?.height,
    metadata?.quality, metadata?.resolution, metadata?.height, metadata?.video_quality,
    metadata?.quality_label, metadata?.resolution_label,
    resolver?.quality, resolver?.resolution
  ];
  for (const candidate of candidates) {
    if (typeof candidate === 'number' && candidate > 0) {
      return candidate >= 1000 ? candidate + 'p' : String(candidate);
    }
    if (typeof candidate === 'string' && candidate.trim() && candidate.toLowerCase() !== 'auto') {
      return candidate.trim();
    }
  }

  // Some resolvers omit the quality field but include it in the variant URL/name.
  const hints = [variant?.url, variant?.name, variant?.title, variant?.filename, resolver?.label]
    .filter((value): value is string => typeof value === 'string').join(' ');
  const match = hints.match(/(?:4320|2160|1440|1080|720|576|540|480|360)\s*p?|\b(?:8k|4k|uhd|qhd|fhd)\b/i);
  return match?.[0] || 'Auto';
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

    for (const [index, variant] of (resolver.variants || []).entries()) {
      const details = variant.url_details || {};
      const candidates = Array.isArray(details.playback_candidates)
        ? details.playback_candidates.map((candidate: any) => str(candidate?.url)).filter(Boolean)
        : [];
      const original = str(variant.url);
      const url = candidates[0] || str(details.proxy_url) || absolute(original, base);
      if (!/^https?:\/\//i.test(url)) continue;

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

      streams.push({
        id: str(resolver.id, 'resolver') + '-' + index + '-' + streams.length,
        url,
        fallbackUrl: candidates[1] || '',
        title: str(resolver.label || resolver.resolve_engine, 'Source'),
        language,
        languageCode: languageCode(variant.language_code || language),
        availableLanguages: languages,
        quality: qualityLabel(variant, resolver),
        mimeType: str(variant.type || resolver.format),
        headers: variant.metadata?.headers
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
