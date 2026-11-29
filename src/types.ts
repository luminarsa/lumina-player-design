export type MediaType = 'movie' | 'tv';

export interface StreamSource {
  id: string;
  url: string;
  fallbackUrl?: string;
  title: string;
  language: string;
  languageCode?: string;
  availableLanguages?: string[];
  quality: string;
  mimeType?: string;
  headers?: Record<string, string>;
}

export interface SubtitleTrack {
  id: string;
  url: string;
  label: string;
  language: string;
  languageCode?: string;
  format?: string;
}
