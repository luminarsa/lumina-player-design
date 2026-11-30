# Lumina Player

TV-first React + TypeScript player. Source discovery is performed exclusively through the Media Source Aggregator; this project does not call the upstream ZXC race API.

## Configuration

Set these Render Static Site build environment variables:
- `VITE_SOURCE_API_URL=https://media-source-aggregator-1.onrender.com`
- `VITE_TMDB_API_READ_ACCESS_TOKEN=YOUR_TMDB_API_READ_ACCESS_TOKEN`

The player authenticates to TMDB v3 with the API Read Access Token as a Bearer token. It fetches movie/show details, season artwork, and the selected TV episode's title and overview. TMDB is used only for presentation metadata; the Media Source Aggregator remains responsible for streams and subtitles.

**Security note:** Vite embeds `VITE_*` variables in the browser bundle. A token supplied this way is visible to users who inspect the deployed site. For a private credential, put TMDB requests behind a server-side proxy and keep the token in that server's environment instead. Never commit a real token.

## Playback

- Movie endpoint: `/api/sources/movie/{tmdb_id}`
- TV endpoint: `/api/sources/tv/{tmdb_id}/{season}/{episode}`
- Autoplay is attempted as soon as a candidate is ready. If audible autoplay is blocked, muted autoplay is attempted and audio is restored on the first interaction.
- Full-bleed embedded layout, with Exit and no fullscreen toggle.
- D-pad: OK/Enter activates/resumes; left/right seeks when video is focused and navigates focused controls/menus; up/down reveals and moves through controls and menus.
- English-capable candidates are prioritized; failed candidates are silently skipped in aggregator order. A friendly message appears after eight seconds.
- Language selection uses aggregator-provided language metadata; subtitles remain independently selectable.
- Settings expose available HLS qualities and playback speed, never source choices.
- Before playback, the player shows title, artwork, and synopsis. For TV, it fetches the selected episode's title and synopsis and uses season artwork when available.
- Pausing keeps the actual video frame visible beneath the pause information. The Watchlist and Exit actions appear only after the user reveals controls with the D-pad; neither is focused by default.
- Watchlist integration sends `LUMINA_ADD_TO_WATCHLIST` to the embedding parent with the current media metadata and dispatches a `lumina-add-to-watchlist` window event. The host app must handle that event to persist the item.
- Exit sends `LUMINA_PLAYER_EXIT` to the embedding parent and dispatches `lumina-player-exit`.

## Render

Create a Static Site from `luminarsa/lumina-player-design`, branch `main`; build command `npm install && npm run build`; publish directory `dist`. Configure the environment variables above.

The embedding host should use a full-size iframe with `allow="autoplay; fullscreen; picture-in-picture"` and listen for `LUMINA_PLAYER_EXIT` to close its player view.
