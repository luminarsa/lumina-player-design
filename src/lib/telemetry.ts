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
  // Use the platform UUID generator when available. Avoid a getRandomValues
  // fallback here because some TypeScript DOM library versions narrow crypto
  // incorrectly when feature-detecting optional Crypto members.
  if (typeof globalThis.crypto !== 'undefined' &&
      typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }

  // RFC 4122 version 4 fallback for older/insecure browser contexts.
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (character) => {
    const random = Math.floor(Math.random() * 16);
    const value = character === 'x' ? random : (random & 0x3) | 0x8;
    return value.toString(16);
  });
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
