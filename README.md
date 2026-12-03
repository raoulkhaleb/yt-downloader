# YouTube Downloader

A full-stack web app for downloading:

- YouTube videos as MP4 or audio as MP3
- Instagram public Reels as MP4

## Features

- Download YouTube videos in 480p, 720p, 1080p, or best available quality
- Extract YouTube audio as MP3
- Live title/thumbnail preview for Instagram Reels
- Dedicated YouTube and Instagram pages
- Instagram Reel extraction with retries, timeout handling, redirect support, and optional cookies
- Streams directly to your browser; nothing is stored permanently

## Requirements

- **Node.js** v20.12+ - https://nodejs.org (needed for built-in `.env` loading)
- **yt-dlp** - https://github.com/yt-dlp/yt-dlp#installation
- **ffmpeg** - https://ffmpeg.org/download.html (required for 1080p and MP3 conversion)

## Install & Run

```bash
npm install
npm start
```

Open `http://localhost:5173` in your browser.

- YouTube page: `http://localhost:5173/youtube`
- Instagram page: `http://localhost:5173/instagram`

For development with auto-restart:

```bash
npm run dev
```

Run tests with:

```bash
npm test
```

## Configuration

Copy `.env.example` to `.env` and edit as needed. The server loads `.env` on
startup automatically - no extra flags or packages required.

| Variable | Default | Description |
|---|---|---|
| `PORT` | `5173` | Port the server listens on |
| `YTDLP_PATH` | `yt-dlp` | Path to the `yt-dlp` binary |
| `FFMPEG_LOCATION` | *(system PATH)* | Directory containing ffmpeg |
| `COOKIES_FROM_BROWSER` | *(none)* | Browser to pull YouTube cookies from (`firefox`, `chrome`, `edge`) |
| `COOKIES_FILE` | *(none)* | Path to a Netscape-format cookies.txt for YouTube/server deployments |
| `INSTAGRAM_COOKIES_FROM_BROWSER` | *(none)* | Browser to pull Instagram cookies from when public access is not enough |
| `INSTAGRAM_COOKIES_FILE` | *(none)* | Path to Instagram cookies.txt; preferred for production reliability |

## Troubleshooting YouTube Downloads

If downloads suddenly stop working - especially with `HTTP Error 403` or
"unable to download video data" - **update `yt-dlp` first**. YouTube changes its
player regularly, and a version that is a few weeks old can still fetch titles
and format lists while every actual media download fails.

The API surfaces this as: *"YouTube rejected the download - this usually means
yt-dlp is out of date."* See [Updating yt-dlp](#updating-yt-dlp) below.

For videos that require sign-in or are age-restricted, set `COOKIES_FROM_BROWSER`
or `COOKIES_FILE` in `.env`.

## Instagram Notes

- Supported URL patterns: `instagram.com/reel/...`, `m.instagram.com/reel/...`, `instagram.com/share/reel/...`, and compatible `/p/...` links that resolve to a Reel.
- Image posts, carousels, stories, profiles, and generic post pages are intentionally excluded.
- Private, expired, deleted, rate-limited, and non-Reel links return explicit API errors.
- Best available quality is used for Instagram.
- If reels start failing, update `yt-dlp` first before changing code.

## Updating yt-dlp

YouTube and Instagram both change frequently. Keep `yt-dlp` up to date if downloads stop working.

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

Export YouTube cookies from your local machine:

```bash
yt-dlp --cookies-from-browser firefox --cookies cookies.txt --skip-download https://www.youtube.com/watch?v=jNQXAC9IVRw
```

Upload `cookies.txt` to the server, then set `COOKIES_FILE` in `.env`.

If Instagram reels need login context in production, set `INSTAGRAM_COOKIES_FILE` to the same file or to a dedicated Instagram cookie export.

Run with PM2 for persistence:

```bash
npm install -g pm2
pm2 start server.js --name yt-downloader
pm2 save && pm2 startup
```

## Desktop app (Windows)

```powershell
npm run build:exe
```

This builds `dist\Downloader.exe` (about 175 MB): one file containing Node, the app, yt-dlp and ffmpeg. Nothing else needs to be installed. Double-click it to open the app in its own window. Closing the window quits it.

- On first launch it unpacks into `%LOCALAPPDATA%\Downloader` and updates its yt-dlp copy in the background.
- For cookies or other settings, put a `.env` file (same format as `.env.example`) in `%LOCALAPPDATA%\Downloader`.
- Logs go to `%LOCALAPPDATA%\Downloaderpp.log`.
- It needs Edge or Chrome to open its own window. Without one it uses your default browser, and then it stays running in the background after you close the tab.

If you just want a desktop shortcut that runs this project folder instead, use `scripts\install-shortcut.ps1`.
