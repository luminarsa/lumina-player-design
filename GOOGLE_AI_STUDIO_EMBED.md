# Google AI Studio — Lumina Player Embed Contract

This guide is for the host React site. The player is served from your deployed Lumina player origin and runs inside an iframe.

## 1. Embed URL and branding

Use a movie or TV route:

- Movie: `/movie/{tmdb_id}` or `/movie/{imdb_id}`
- TV: `/tv/{tmdb_id}/{season}/{episode}` or `/tv/{imdb_id}/{season}/{episode}`

Supported optional query parameters:

| Parameter | Example | Meaning |
|---|---|---|
| `brand` | `brand=My%20Stream` | Brand text displayed in the player header |
| `mark` | `mark=M` | Logo mark/initial shown beside the brand |
| `color` | `color=%23ff4f87` | Accent hex color for progress, focus and selected controls; `#` is optional |
| `title` | `title=Finding%20Nemo` | Fallback display title |
| `api` | URL-encoded aggregator URL | Optional Media Source Aggregator base URL override |

Example:

```tsx
const PLAYER_ORIGIN = 'https://YOUR-PLAYER-DOMAIN';
const playerUrl =
  PLAYER_ORIGIN +
  '/movie/533535?brand=' + encodeURIComponent('My Stream') +
  '&mark=' + encodeURIComponent('M') +
  '&color=' + encodeURIComponent('#ff4f87');

<iframe
  id="lumina-player"
  title="Lumina Player"
  src={playerUrl}
  allow="autoplay; fullscreen; picture-in-picture"
  allowFullScreen
  style={{ width: '100%', height: '100%', border: 0, display: 'block' }}
/>
```

For a TV episode, replace the route with `/tv/1399/1/1`. Autoplay is handled by the player; do not add an autoplay parameter.

## 2. Watchlist API connection

Do not put the bearer token in the iframe URL. After the iframe loads, send the configuration to the player with `postMessage`:

```ts
const PLAYER_ORIGIN = 'https://YOUR-PLAYER-DOMAIN';
const WATCHLIST_ENDPOINT = 'https://YOUR-SITE-API.example.com/api/watchlist';
const userAccessToken = 'USER_ACCESS_TOKEN';

function configureLumina(frame: HTMLIFrameElement) {
  frame.contentWindow?.postMessage(
    {
      type: 'LUMINA_CONFIG',
      data: {
        // User-scoped bearer token used by Lumina for its own telemetry API calls.
        // Do not place this token in the iframe URL.
        bearerToken: userAccessToken,
        // Supply the platform UUID when available; null is allowed.
        platformId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
        watchlist: {
          url: WATCHLIST_ENDPOINT,
          token: userAccessToken,
          platformId: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
          method: 'POST'
        }
      }
    },
    PLAYER_ORIGIN
  );
}
```

Call `configureLumina(frame)` from the iframe's `onLoad` handler. If the user signs in, signs out, or refreshes their access token while the player is open, send `LUMINA_CONFIG` again with the current token.

When the user chooses **＋ Watchlist**, Lumina sends a POST request to the configured endpoint with:

```json
{
  "type": "movie",
  "id": "533535",
  "tmdbId": "533535",
  "mediaType": "movie",
  "title": "Example title",
  "poster": "https://image.tmdb.org/...",
  "overview": "Synopsis text",
  "addedAt": "2026-11-30T12:00:00.000Z"
}
```

For TV, the payload also includes numeric `season` and `episode` fields. The request uses:

- `Authorization: Bearer USER_ACCESS_TOKEN`
- `Content-Type: application/json`
- `Accept: application/json`

Your endpoint should return a 2xx response when the item is saved. Configure CORS to allow requests from the deployed player origin. If your existing watchlist API expects a different body shape, adapt it in your backend proxy.

**Security:** a token delivered to browser JavaScript is not secret; users can inspect it in DevTools. For production, prefer a short-lived, user-scoped token or a host/backend proxy. Never expose a long-lived server secret in the React app.

The player also continues to send `LUMINA_ADD_TO_WATCHLIST` to the parent for compatibility. When you have configured the player's API request above, treat this message as a notification only—do not POST it again from the host or you will create duplicate watchlist entries. The player sends `LUMINA_WATCHLIST_RESULT` after the API request, with `data.success` and the media data (or an error).

## 3. Lumina server telemetry

The player also creates and updates playback sessions directly on your Lumina backend. Configure the Render environment variable:

- `VITE_LUMINA_API_URL=https://unified-streaming-backend.onrender.com`

The player creates a session when playback first starts, then sends a progress event after each 60 seconds of actual playback-time advancement. It also sends play, pause, seeked and ended events. Requests use the `bearerToken` and optional `platformId` delivered in `LUMINA_CONFIG`. If no bearer token is provided, the player does not create a telemetry session or send telemetry events. For movies, season and episode are null; for TV, the current season and episode are included. The player generates UUIDs for the client session key and each event key.

The player does not store or expose the server's telemetry session ID to the host. Your host can continue to use the `PLAYER_EVENT` and `MEDIA_DATA` postMessage events for its own Continue Watching feature.

## 4. Telemetry and Continue Watching

Lumina does not save watch history. The host site owns the Continue Watching database and should persist/merge the data it receives.

Listen for messages and validate both the player origin and iframe window:

```ts
const PLAYER_ORIGIN = 'https://YOUR-PLAYER-DOMAIN';
const frame = document.querySelector<HTMLIFrameElement>('#lumina-player');

window.addEventListener('message', async (event) => {
  if (event.origin !== PLAYER_ORIGIN) return;
  if (event.source !== frame?.contentWindow) return;

  const message = event.data;

  if (message?.type === 'MEDIA_DATA') {
    // Save/merge message.data into your Continue Watching record.
    // For TV, merge show_progress by keys such as "s1e2";
    // do not replace earlier episode entries with only this episode.
  }

  if (message?.type === 'PLAYER_EVENT') {
    const {
      event: eventName, currentTime, duration,
      tmdbId, mediaType, season, episode
    } = message.data;

    // Record play, pause, seeked, ended and timeupdate analytics.
    // Use currentTime / duration to calculate progress.
  }

  if (message?.type === 'LUMINA_WATCHLIST_RESULT') {
    // data.success indicates whether the configured API accepted the item.
  }

  if (message?.type === 'LUMINA_PLAYER_EXIT') {
    // Close the player modal/page or navigate back to the title details.
  }
});
```

### Message payloads

- `MEDIA_DATA`: media ID/type, title, poster/backdrop paths, `progress.watched` and `progress.duration` in seconds, and `last_updated`. TV also includes episode/season totals when TMDB supplies them, last watched season/episode, and `show_progress` keyed as `s{season}e{episode}`.
- `PLAYER_EVENT`: `event` (`play`, `pause`, `seeked`, `ended`, `timeupdate`), `currentTime`, `duration`, `tmdbId`, `mediaType`, and TV `season`/`episode` when applicable.
- `timeupdate` telemetry is emitted every 15 seconds, not on every video frame.

Persist `MEDIA_DATA` as the latest resume state and use `PLAYER_EVENT` for event analytics. Merge TV episode progress so watching a new episode does not erase the user's previously watched episodes.

## 4. Player interaction behavior

- The control dock, settings menu and language menu hide after four seconds without interaction, including while a D-pad control is focused.
- When the menu hides, focus is cleared. The next OK/Enter action is handled by the player as the normal play/pause action.
- The player branding is slightly larger than the previous build.
