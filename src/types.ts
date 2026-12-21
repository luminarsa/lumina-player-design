export type MediaType = 'movie' | 'tv';

export interface StreamSource {
  id: string;
  url: string;
  fallbackUrl?: string;
  directUrl?: string;
  proxyUrl?: string;
  candidateUrls?: string[];
  title: string;
  serverName: string;
  language: string;
  languageCode: string;
  availableLanguages?: string[];
  quality: string;
  advertisedQuality?: string;
  sourceType?: string;
  urlKind?: string;
  resolverId?: string;
  mimeType?: string;
  headers?: Record<string, string>;
}

export interface SubtitleTrack {
  id: string;
  url: string;
  fallbackUrl?: string;
  label: string;
  language: string;
  languageCode: string;
  format?: string;
}
