# Claude Project Guide

## Project Overview

This is a minimal Node.js + Express app that serves static frontend pages and provides API endpoints to download media. Both YouTube and Instagram use `yt-dlp`. The Instagram path is limited to Reel video downloads.

## Stack

- `yt-dlp` (system dependency for YouTube and Instagram)
- `ffmpeg` (required for MP3 extraction and some merged YouTube formats; not needed for reels because Instagram serves single-file MP4s)

## Environment

Copy `.env.example` to `.env` and configure the variables listed there.

Cookie precedence:

- YouTube: `COOKIES_FILE` > `COOKIES_FROM_BROWSER`
- Instagram: `INSTAGRAM_COOKIES_FILE` > `INSTAGRAM_COOKIES_FROM_BROWSER` > generic cookie settings

## Code Conventions In This Repo

- Keep implementation simple and dependency-light.
- Preserve current behavior around:
  - YouTube URL validation (`isValidYouTubeUrl`)
  - filename sanitization (`sanitizeFilename`)
  - temp file cleanup on success/error/client disconnect
  - bounded stderr buffering for spawned process errors
- Keep frontend JS framework-free.
- Shared Reel URL validation belongs in `public/js/instagram-url.js`.

## Safety and Reliability Notes

- Do not store downloaded media permanently; current design streams temp files and deletes them.
- Ensure temp files are removed on all error paths.
- Do not log sensitive cookie values or file contents.
- Retain clear user-facing errors for missing `yt-dlp` / `ffmpeg`.
- Instagram logs should help debugging without exposing cookie contents.

## What To Verify After Changes

- `npm start` launches without syntax/runtime errors.
- `npm test` passes.
- UI loads and accepts valid YouTube URLs.
- `/api/info` returns title/id for a valid YouTube URL.
- YouTube video download works for at least one quality.
- YouTube audio download produces a playable `.mp3`.
- `/api/instagram/info` returns metadata for a public Reel and clear errors for invalid/private/deleted links.
- `/api/instagram/download/video` produces a playable `.mp4` and cleans temp files afterward.

## Non-Goals (Unless Requested)

- Full frontend framework migration
- Persistent download/job storage
- Authentication or multi-user state
- Queue workers/background processing
