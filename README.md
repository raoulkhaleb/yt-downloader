# YouTube Downloader

A full-stack web app for downloading YouTube videos as MP4 or audio as MP3. Paste a URL, pick a quality, and download — no accounts or sign-ups needed.

## Features

- Download videos in 480p, 720p, 1080p, or best available quality
- Extract audio as MP3
- Live video thumbnail and title preview on paste
- Streams directly to your browser — nothing stored on disk permanently

## Requirements

- **Node.js** v18+ — https://nodejs.org
- **yt-dlp** — https://github.com/yt-dlp/yt-dlp#installation
- **ffmpeg** — https://ffmpeg.org/download.html (required for 1080p and MP3 conversion)

## Install & Run

```bash
npm install
npm start
```

Open http://localhost:5173 in your browser.

For development with auto-restart on file changes:

```bash
npm run dev
```

## Configuration

Copy `.env.example` to `.env` and edit as needed:

```bash
cp .env.example .env
```

| Variable | Default | Description |
|---|---|---|
| `PORT` | `5173` | Port the server listens on |
| `YTDLP_PATH` | `yt-dlp` | Path to yt-dlp binary |
| `FFMPEG_LOCATION` | *(system PATH)* | Directory containing ffmpeg |
| `COOKIES_FROM_BROWSER` | *(none)* | Browser to pull YouTube cookies from (`firefox`, `chrome`, `edge`) |
| `COOKIES_FILE` | *(none)* | Path to a Netscape-format cookies.txt (for server deployments) |

## Updating yt-dlp

YouTube changes frequently — keep yt-dlp up to date if downloads stop working.

**If installed via pip:**
```bash
pip install -U yt-dlp
```

**If installed as a standalone binary (Linux/Mac):**
```bash
sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp
```

**If installed via winget (Windows):**
```bash
winget upgrade yt-dlp
```

## Deploying to a Server

On a Linux VPS, install system dependencies:

```bash
sudo apt install -y nodejs ffmpeg
sudo curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp
sudo chmod a+rx /usr/local/bin/yt-dlp
```

Export YouTube cookies from your local machine (servers have no browser):

```bash
yt-dlp --cookies-from-browser firefox --cookies cookies.txt --skip-download https://www.youtube.com/watch?v=jNQXAC9IVRw
```

Upload `cookies.txt` to the server, then set `COOKIES_FILE` in your `.env`.

Run with PM2 for persistence:

```bash
npm install -g pm2
pm2 start server.js --name yt-downloader
pm2 save && pm2 startup
```
