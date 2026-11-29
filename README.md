# Lumina Player

Standalone React + TypeScript playback surface for Lumina. The player obtains its source catalogue exclusively from the deployed **Media Source Aggregator**. It does not call the upstream ZXC race endpoint.

## Architecture

`Lumina website → Lumina Player → Media Source Aggregator → normalized resolver catalogue`

Default aggregator:
`https://media-source-aggregator-1.onrender.com`

The player calls these GET endpoints:

- Movie: `/api/sources/movie/{tmdb_id}`
- TV episode: `/api/sources/tv/{tmdb_id}/{season}/{episode}`

The aggregator returns resolver results, variants, ordered playback candidates, language capabilities, audio metadata, and subtitle catalogues. The player flattens the resolver variants for playback and uses the aggregator's candidate order (direct upstream URL, then proxy candidate where supplied). Stream URLs are playback resources from the aggregator response; they are not separate source-discovery API calls.

## Run locally

```bash
npm install
cp .env.example .env
npm run dev
npm run build
```

Set `VITE_SOURCE_API_URL` to the **base URL** of your Media Source Aggregator. Do not set it to the upstream ZXC race endpoint. The optional `api` URL query parameter can override the base URL for testing.

## URL parameters

- `type=movie` or `type=tv`
- `id={TMDB_ID}`
- `season={number}` and `episode={number}` for TV
- `title={display title}` (optional)
- `year={release year}` (optional)
- `api={aggregator base URL}` (optional override; base URL only)

Examples:

- Movie: `/?type=movie&id=533535&title=Example%20Movie`
- TV: `/?type=tv&id=1399&season=1&episode=1&title=Example%20Show`

## Playback behavior

- HLS playback uses hls.js where Media Source Extensions are supported.
- English-capable sources are prioritized when the catalogue provides English language metadata.
- The source/language menu is populated from returned variant and audio/dub language capabilities only.
- Subtitle tracks are read from the aggregator's independent top-level, resolver-level, and variant-level subtitle catalogues. SRT subtitles are converted to WebVTT in the browser.
- The player starts at 40% volume, supports seeking, playback speed, fullscreen, subtitle selection, and HLS rendition quality selection when the master playlist exposes levels.
- When the aggregator supplies multiple playback candidates, the player starts with the first candidate and can retry the supplied fallback candidate if playback fails.

## Deploy to Render

Create a **Static Site** from `luminarsa/lumina-player-design`, branch `main`:

- Build command: `npm install && npm run build`
- Publish directory: `dist`
- Environment variable: `VITE_SOURCE_API_URL=https://media-source-aggregator-1.onrender.com`

Then select **Create Static Site**. Render will build the Vite app and publish the `dist` directory. Future commits to the connected branch trigger redeploys automatically.

Important: Vite embeds `VITE_*` values at build time. If you change the aggregator URL in Render's environment settings, trigger a new build/deploy.

## Embed in Lumina

Host the player on Render, then iframe its URL only from movie and TV episode pages. Pass the parameters above. Keep the player off the homepage. Example:

```html
<iframe
  src="https://YOUR-PLAYER.onrender.com/?type=movie&id=533535&title=Example"
  allow="autoplay; fullscreen; picture-in-picture"
  allowfullscreen
  title="Lumina Player"
></iframe>
```

## Integration notes

- The browser must be allowed by the aggregator and media hosts to make the required cross-origin requests. If catalogue loading works but a stream or subtitle fails, inspect the browser network console for CORS, expired signed URLs, or upstream playback restrictions.
- The aggregator is the source of truth for resolver parsing and source discovery. Do not add provider scrapers or call the upstream race endpoint from this project.
- Audio-language switching between separate returned variants works by selecting the corresponding source. In-stream multi-audio track switching, source health scoring across all variants, fully seamless cross-resolver failover, movie metadata overlays, and automatic next-episode progression are further enhancements to validate against live playback behavior.
- A source's advertised quality label is metadata; actual quality choices come from HLS master playlist levels when available.
