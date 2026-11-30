# Lumina Player

TV-first React + TypeScript player. Source discovery is performed exclusively through the Media Source Aggregator; this project does not call the upstream ZXC race API.

## Configuration
Set these Render Static Site variables before building:
- `VITE_SOURCE_API_URL=https://media-source-aggregator-1.onrender.com`
- `VITE_TMDB_API_KEY=YOUR_TMDB_API_KEY`

Vite embeds `VITE_*` values at build time, so changing them requires a new deploy.

## Playback
- Movie endpoint: `/api/sources/movie/{tmdb_id}`
- TV endpoint: `/api/sources/tv/{tmdb_id}/{season}/{episode}`
- Autoplay is attempted as soon as a candidate is ready. If audible autoplay is blocked, muted autoplay is attempted and audio is restored on the first interaction.
- Full-bleed embedded layout, with Exit and no fullscreen toggle.
- D-pad: OK/Enter activates controls; left/right seeks when video is focused and navigates focused controls/menus; up/down enters and moves through controls and menus.
- English-capable candidates are prioritized; failed candidates are silently skipped in aggregator order. A friendly message appears after eight seconds.
- Language selection uses aggregator-provided language metadata; subtitles remain independently selectable.
- Settings expose available HLS qualities and playback speed, never source choices.
- TMDB metadata is shown before playback and as a text overlay when paused.

## Render
Create a Static Site from `luminarsa/lumina-player-design`, branch `main`; build command `npm install && npm run build`; publish directory `dist`. Configure the two environment variables above.

The embedding host should use a full-size iframe with `allow="autoplay; fullscreen; picture-in-picture"` and listen for `LUMINA_PLAYER_EXIT` postMessage to close its player view.
