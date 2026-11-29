# Lumina Player

Standalone React + TypeScript playback surface. It connects directly to the deployed Lumina race resolver using POST and newline-delimited JSON events.

## Run

    npm install
    cp .env.example .env
    npm run dev
    npm run build

## URL parameters

- type=movie or tv
- id=TMDB ID
- season and episode for TV
- title and year are optional display/request metadata
- api=optional override for the race endpoint

By default, the player posts to https://zxcstream-mirror.ai.studio/api/goat/race with JSON fields tmdbId, mediaType, season, episode, allowHevc, and startServerIdx. The response is parsed as NDJSON: result events contribute stream links; subtitle events are collected independently; the final done event ends the race. Relative /api/stream/proxy URLs are resolved against the race API origin.

The player prioritizes English-labelled streams, defaults to an English subtitle when available, and allows source switching while attempting to preserve playback time. Subtitle records are independent from stream records and are not required to be nested under a source.

## Embed

Build and host this app, then iframe its URL from Lumina movie/episode pages, passing type, id, season, episode and title. Keep it off the homepage.

## Current scope / next validation

This is the first integration foundation. Validate the exact event payload variants against the live race endpoint and test CORS/proxy playback in the deployed browser. DRM, provider-specific headers, full multi-audio switching, robust SRT-to-WebVTT conversion, subtitle delay, automatic source health checks/failover, movie paused metadata, and TV next-episode progression remain follow-up work.
