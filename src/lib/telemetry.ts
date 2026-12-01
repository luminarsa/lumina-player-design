export type TelemetryMediaType = 'movie' | 'tv';
export type TelemetryEventType = 'play' | 'pause' | 'seeked' | 'ended' | 'timeupdate';

export interface TelemetryConfig {
  baseUrl: string;
  token: string;
  platformId: string | null;
  tmdbId: number;
  mediaType: TelemetryMediaType;
}

export interface TelemetryPosition {
  position: number;
  duration: number;
  season?: number | null;
  episode?: number | null;
}

function uuid(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((b) => b.toString(16).padStart(2, '0'));
  return `${hex.slice(0, 4).join('')}-${hex.slice(4, 6).join('')}-${hex.slice(6, 8).join('')}-${hex.slice(8, 10).join('')}-${hex.slice(10).join('')}`;
}

export class LuminaTelemetry {
  private sessionId: string | null = null;
  private sessionPromise: Promise<string | null> | null = null;

  constructor(private readonly config: TelemetryConfig) {}

  private get headers() {
    return {
      Authorization: `Bearer ${this.config.token}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
  }

  private async ensureSession(): Promise<string | null> {
    if (this.sessionId) return this.sessionId;
    if (this.sessionPromise) return this.sessionPromise;

    this.sessionPromise = (async () => {
      try {
        const response = await fetch(`${this.config.baseUrl}/api/v1/telemetry/sessions`, {
          method: 'POST',
          headers: this.headers,
          body: JSON.stringify({
            client_session_key: uuid(),
            tmdb_id: this.config.tmdbId,
            media_type: this.config.mediaType,
            platform_id: this.config.platformId,
            player_provider: 'Lumina Player',
            tracking_mode: 'player_events',
          }),
        });
        if (!response.ok) throw new Error(`Telemetry session request failed: ${response.status}`);
        const data = await response.json();
        if (typeof data.id !== 'string' || !data.id) throw new Error('Telemetry response did not contain a session ID');
        this.sessionId = data.id;
        return this.sessionId;
      } catch (error) {
        this.sessionPromise = null;
        console.warn('[Lumina telemetry] Could not create playback session.', error);
        return null;
      }
    })();

    return this.sessionPromise;
  }

  async send(eventType: TelemetryEventType, position: TelemetryPosition): Promise<void> {
    const sessionId = await this.ensureSession();
    if (!sessionId) return;

    const body = {
      event_key: uuid(),
      event_type: eventType,
      position_seconds: Math.max(0, Math.floor(position.position || 0)),
      duration_seconds: Math.max(0, Math.floor(position.duration || 0)),
      season_number: this.config.mediaType === 'tv' ? position.season ?? null : null,
      episode_number: this.config.mediaType === 'tv' ? position.episode ?? null : null,
      client_timestamp: new Date().toISOString(),
      visible: document.visibilityState === 'visible',
      payload: {},
    };

    try {
      const response = await fetch(`${this.config.baseUrl}/api/v1/telemetry/sessions/${encodeURIComponent(sessionId)}/events`, {
        method: 'POST',
        headers: this.headers,
        body: JSON.stringify(body),
        keepalive: eventType === 'pause' || eventType === 'ended',
      });
      if (!response.ok) console.warn(`[Lumina telemetry] Event request failed: ${response.status}`);
    } catch (error) {
      console.warn('[Lumina telemetry] Could not send playback event.', error);
    }
  }
}
