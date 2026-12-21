# Lumina Player

TV-first React + TypeScript player. Source discovery is performed exclusively through the Media Source Aggregator; this project does not call the upstream ZXC race API.

## Embed URLs

Use a direct path in the iframe. Both TMDB IDs and IMDb IDs are supported:

- Movie: `/movie/{tmdb_id}` or `/movie/{imdb_id}`
- TV episode: `/tv/{tmdb_id}/{season_number}/{episode_number}` or `/tv/{imdb_id}/{season_number}/{episode_number}`

Examples:

```html
<iframe
  src="https://YOUR-PLAYER-DOMAIN/movie/533535"
  allow="autoplay; fullscreen; picture-in-picture"
  allowfullscreen
  style="width:100%;height:100%;border:0"
></iframe>

<iframe
  src="https://YOUR-PLAYER-DOMAIN/tv/1399/1/1?color=4f8cff&logo=Paramount%2B&mark=P"
  allow="autoplay; fullscreen; picture-in-picture"
  allowfullscreen
  style="width:100%;height:100%;border:0"
></iframe>
```

Autoplay is enforced by default; there is no autoplay query parameter. Native browser audio is the default playback route. Optional DSP profiles are only activated when explicitly selected by the viewer; DSP initialization or suspension must not prevent normal native playback. Lumina applies a fail-closed **No Sound – No Play** startup gate: it does not mark playback successful until the browser exposes evidence of decoded audio or an enabled audio track with advancing playback. If audio cannot be verified, Lumina pauses and reloads that source once, then rejects it and tries the next source. The player never intentionally falls back to muted playback. If the browser blocks audible autoplay, the normal Play action retries inside a user gesture. Browser/OS speaker mute and physical speaker output cannot be measured reliably by web pages, so the guard verifies browser-visible audio decoding/track evidence rather than claiming to measure sound at the speakers.

## Embed customization

All settings are optional:

| Parameter | Example | Purpose |
|---|---|---|
| `color` | `color=4f8cff` | Accent color for the seek/progress bars, logo mark and focused actions. Supply a hex value without the `#`. |
| `brand` | `brand=Paramount%2B` | Brand text in the player header (preferred). `logo` remains supported as a legacy alias. |
| `mark` | `mark=P` | Logo mark/initial. Defaults to the first character of `logo`; Disney defaults to `D`. |
| `title` | `title=Finding%20Nemo` | Optional fallback title. |
| `api` | `api=https%3A%2F%2F...` | Optional aggregator base URL override. |\n\nBranding example: `?brand=My%20Stream&mark=M&color=%23ff4f87`. The brand text and mark are independent; `color` accepts a hex value with or without `#`.

The player does not currently implement Skip Intro. It will be added when a reliable intro-timestamp source is available.

## Configuration

Set these Render Static Site build environment variables:

- `VITE_SOURCE_API_URL=https://media-source-aggregator-1.onrender.com`
- `VITE_TMDB_API_READ_ACCESS_TOKEN=YOUR_TMDB_API_READ_ACCESS_TOKEN`

Use the TMDB **API Read Access Token** as a Bearer token. The player uses it for metadata, IMDb-to-TMDB ID resolution, and discovering the next episode. TMDB is used only for presentation metadata and episode order; the Media Source Aggregator remains responsible for streams and subtitles.

**Security note:** Vite embeds `VITE_*` variables in the browser bundle. A token supplied this way is visible to users who inspect the deployed site. For a private credential, put TMDB requests behind a server-side proxy and keep the token in that server's environment instead. Never commit a real token.

## Playback and TV progression

- Movie catalogue fallback: `GET /api/sources/movie/{tmdb_id}`
- TV catalogue fallback: `GET /api/sources/tv/{tmdb_id}/{season}/{episode}`
- Movie incremental stream: `WS /api/sources/movie/{tmdb_id}/events`
- TV incremental stream: `WS /api/sources/tv/{tmdb_id}/{season}/{episode}/events`

The player connects to the MSA WebSocket and starts from the first preferred playable result without waiting for the full provider search. Later results are appended without changing the active source. After playback is stable, higher-quality candidates are tested on a separate muted media element at the current playhead; only candidates that sustain playback and provide forward buffer are eligible for transition. Automatic upgrades retain the current language and prioritize the same streaming format and matching codec metadata before cross-format alternatives. The current playhead is restored before playback resumes. The old HTTP catalogue fallback remains supported.
- When a TV episode has 45 seconds remaining, a Next Episode prompt appears for 15 seconds. Its accent-colored fill indicates the prompt countdown. Choosing it immediately loads the next episode; if it is dismissed or times out, the player automatically loads the next episode when the current episode ends.
- The next episode is discovered from TMDB. If the current episode is the season finale, the player selects the first episode of the next available regular season. Specials (season 0) are skipped.
- Failed candidates are silently skipped in aggregator order. English-capable candidates are prioritized.
- Language selection uses aggregator-provided language metadata; subtitles remain independently selectable.
- Settings expose available HLS qualities and playback speed, never source choices.
- Before playback, the player shows title, artwork, and synopsis. For TV, it fetches the selected episode's title and synopsis and uses season artwork when available.
- Pausing keeps the actual video frame visible beneath a vertically centered overlay. The overlay says “You Watching” and “Paused”; Watchlist and Exit buttons are visible immediately, while the playback control dock remains hidden until D-pad up/down.
- Watchlist integration sends `LUMINA_ADD_TO_WATCHLIST` to the embedding parent with current media metadata and dispatches a `lumina-add-to-watchlist` window event.
- Exit sends `LUMINA_PLAYER_EXIT` to the embedding parent and dispatches `lumina-player-exit`.

## Host-site watchlist configuration\n\nSend configuration from the host page after the iframe loads. Keep the endpoint and token out of the iframe URL:\n\n```js\nconst PLAYER_ORIGIN = 'https://YOUR-PLAYER-DOMAIN';\nconst frame = document.querySelector('#lumina-player');\nframe.addEventListener('load', () => {\n  frame.contentWindow.postMessage({\n    type: 'LUMINA_CONFIG',\n    data: {\n      watchlist: {\n        url: 'https://YOUR-SITE-API.example.com/api/watchlist',\n        token: 'USER_ACCESS_TOKEN',\n        method: 'POST'\n      }\n    }\n  }, PLAYER_ORIGIN);\n});\n```\n\nThe player sends JSON with `type`, `id`, `tmdbId`, `mediaType`, `title`, `poster`, `overview`, `addedAt`, and (for TV) `season` and `episode`. Your endpoint should accept this shape or adapt it in a server-side proxy. On success/failure, the player posts `LUMINA_WATCHLIST_RESULT` to the parent with `data.success` and the media payload. Configure CORS on your API to allow your player origin. A bearer token in browser code is visible to the end user even when sent by `postMessage`; for production, use a short-lived scoped token or a host/backend proxy rather than a long-lived secret.\n\n## Host-site telemetry

The player does not persist or cache watch history. It periodically sends progress to the parent page using `window.postMessage`. The host site owns persistence and should validate `event.origin` against its deployed player origin before accepting messages.

```js
window.addEventListener('message', (event) => {
  if (event.origin !== 'https://YOUR-PLAYER-DOMAIN') return;

  if (event.data?.type === 'MEDIA_DATA') {
    const media = event.data.data;
    // Merge this payload into the host site's own Continue Watching store.
    // For TV, merge show_progress by its s{season}e{episode} key.
  }

  if (event.data?.type === 'PLAYER_EVENT') {
    const { event: eventType, currentTime, duration, tmdbId,
      mediaType, season, episode } = event.data.data;
    // Handle play, pause, seeked, ended and periodic timeupdate events.
  }
});
```

`MEDIA_DATA.data` contains the media ID/type, title, poster/backdrop paths, current progress (`watched` and `duration` in seconds), and `last_updated`. TV payloads additionally include episode/season totals when TMDB provides them, the last watched season/episode, and an in-memory `show_progress` map keyed like `s1e2`. The player sends the current episode's progress in that map; the host should merge it with its previously stored episode entries.

`PLAYER_EVENT.data` contains `event` (`play`, `pause`, `seeked`, `ended`, or `timeupdate`), `currentTime`, `duration`, `tmdbId`, `mediaType`, and TV `season`/`episode` fields where applicable. `timeupdate` is sent every 15 seconds, not on every video frame.

## Render

Create a Static Site from `luminarsa/lumina-player-design`, branch `main`; build command `npm install && npm run build`; publish directory `dist`. Configure the environment variables above. The `public/_redirects` file routes deep-link embed URLs back to the SPA.

The embedding host should use a full-size iframe with `allow="autoplay; fullscreen; picture-in-picture"` and listen for `LUMINA_PLAYER_EXIT` to close its player view.


## Shaka playback experiment

This branch runs Shaka Player for HLS and MPEG-DASH sources while keeping Lumina's existing React UI, controls, MSA discovery flow, telemetry and direct-to-provider playback. Progressive MP4 continues to use the browser's native media pipeline. The stable Shaka package is used here; experimental MKV playback is not enabled in this build.

Shaka requests manifests and media segments directly from the provider URLs in the browser. There is no MSA media proxy. Provider CORS policy, expired URLs, unsupported codecs and browser-forbidden request headers can still prevent playback.

### Deploy a separate Render preview

Create a **new Static Site** in Render; do not change the production service.

- Repository: `luminarsa/lumina-player-design`
- Branch: `feat/shaka-player-experiment`
- Build command: `npm install && npm run build`
- Publish directory: `dist`
- Add the same existing Lumina environment variables used by the current player:
  - `VITE_SOURCE_API_URL`
  - `VITE_TMDB_API_READ_ACCESS_TOKEN`
  - `VITE_PARENT_SITE_URL`
  - `VITE_LUMINA_API_URL` (if configured on the current service)
- Add `VITE_PLAYBACK_ENGINE=shaka`.

The branch defaults to Shaka mode when `VITE_PLAYBACK_ENGINE` is unset. To run the same branch with the existing HLS.js path as a control, set `VITE_PLAYBACK_ENGINE=hls` and redeploy the preview service. MP4 remains native in both modes.

### Playback comparison checklist

Use the same title, episode, source provider, device, browser and network for both runs. Record:

1. Time from selecting Play/title to first visible video frame.
2. Time from the first usable MSA source arriving to first frame.
3. Whether playback starts successfully and whether English audio is selected.
4. Startup stalls, fatal errors and fallback source changes.
5. Seeking, pause/resume and manual source switching.
6. Actual resolution after playback stabilizes.
7. Results on desktop and Android/WebView.

Test multiple sources rather than relying on a single title. Compare Shaka and HLS.js using the same source list and network conditions. Do not merge this experiment into `main` until the preview has been tested.

## Parent website origin

Configure `VITE_PARENT_SITE_URL` in the Render Static Site environment to the exact origin of the website embedding the player, for example `https://lumina-tv-wa.onrender.com` (no trailing slash). The player uses this origin as the `postMessage` target and accepts `LUMINA_CONFIG` only from this origin. Update this environment variable when the parent website domain changes, then trigger a new deploy because Vite environment variables are embedded at build time. If unset, wildcard messaging remains enabled for local development only.
