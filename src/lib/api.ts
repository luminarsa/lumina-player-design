export interface SourceRequest {
  tmdbId: string;
  mediaType: 'movie' | 'tv';
  season?: number;
  episode?: number;
  title?: string;
  year?: string;
}

export interface AggregatorResponse {
  status: 'ok' | 'partial' | 'empty';
  request?: Record<string, unknown>;
  results?: any[];
  variants?: any[];
  subtitles?: any[];
  global_subtitles?: any[];
  english_subtitles?: any[];
  message?: string | null;
}

export async function loadMedia(
  baseUrl: string,
  request: SourceRequest,
  signal: AbortSignal
): Promise<AggregatorResponse> {
  const base = baseUrl.replace(/\/+$/, '');
  const requestController = new AbortController();
  const abortFromParent = () => requestController.abort();
  if (signal.aborted) requestController.abort();
  else signal.addEventListener('abort', abortFromParent, { once: true });
  const timeout = window.setTimeout(() => requestController.abort(), 10000);
  const path = request.mediaType === 'movie'
    ? '/api/sources/movie/' + encodeURIComponent(request.tmdbId)
    : '/api/sources/tv/' + encodeURIComponent(request.tmdbId) + '/' + request.season + '/' + request.episode;

  try {
    const response = await fetch(base + path, {
      method: 'GET',
      signal: requestController.signal,
      headers: { Accept: 'application/json' }
    });
    if (!response.ok) {
      let detail = '';
      try {
        const body = await response.json();
        detail = typeof body.detail === 'string' ? ': ' + body.detail : '';
      } catch { /* response may not be JSON */ }
      throw new Error('Media Source Aggregator returned HTTP ' + response.status + detail);
    }
    return await response.json() as AggregatorResponse;
  } catch (error) {
    if (requestController.signal.aborted && !signal.aborted) {
      throw new Error('Media Source Aggregator request timed out after 10 seconds');
    }
    throw error;
  } finally {
    window.clearTimeout(timeout);
    signal.removeEventListener('abort', abortFromParent);
  }
}


export function openMediaSourceStream(baseUrl: string, request: SourceRequest): WebSocket {
  const base = new URL(baseUrl);
  base.protocol = base.protocol === 'https:' ? 'wss:' : 'ws:';
  base.pathname = request.mediaType === 'movie'
    ? '/api/sources/movie/' + encodeURIComponent(request.tmdbId) + '/events'
    : '/api/sources/tv/' + encodeURIComponent(request.tmdbId) + '/' + request.season + '/' + request.episode + '/events';
  base.search = '';
  base.hash = '';
  return new WebSocket(base.toString());
}
