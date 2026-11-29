# Lumina Player

Standalone React + TypeScript playback surface with HLS.js, custom controls, source selection, HLS quality selection, speed control, and independent subtitle loading.

## Run

    npm install
    cp .env.example .env
    npm run dev
    npm run build

## URL parameters

- type=movie or tv
- id=TMDB ID
- season and episode for TV
- title=display title
- api=source API URL template (overrides VITE_SOURCE_API_URL)

The API template supports {type}, {id}, {season}, and {episode}. It should return JSON with streams/sources/results and a separate subtitles/captions array. Subtitle records are normalized independently; they do not need to be nested inside streams. Common URL aliases url, link, file and src are supported.

The exact aggregator endpoint and real response envelope must still be verified and configured before production embedding. DRM, special headers/cookies, provider-specific playback, and robust subtitle delay remain follow-up integration work. Mount this player only from movie/episode pages, not the homepage.
