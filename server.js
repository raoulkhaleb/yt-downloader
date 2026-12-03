import express from 'express';
import { spawn } from 'child_process';
import { createReadStream, existsSync } from 'fs';
import { stat, rm } from 'fs/promises';
import path from 'path';
import os from 'os';
import { v4 as uuidv4 } from 'uuid';
import cors from 'cors';
import helmet from 'helmet';
import { fileURLToPath } from 'url';
import { createInstagramService } from './lib/instagram-downloader.js';
import {
  INSTAGRAM_URL_ERROR,
  isValidInstagramVideoUrl,
} from './public/js/instagram-url.js';
import { contentDisposition } from './public/js/download.js';

// APP_ROOT is set by the desktop exe (app/main.js), which extracts public/ elsewhere.
const __dirname = process.env.APP_ROOT || path.dirname(fileURLToPath(import.meta.url));

// Load .env before anything reads process.env. Uses Node's built-in loader to
// stay dependency-free; a missing .env just means "use the defaults below".
const ENV_FILE = path.join(__dirname, '.env');
if (typeof process.loadEnvFile === 'function' && existsSync(ENV_FILE)) {
  try {
    process.loadEnvFile(ENV_FILE);
  } catch (err) {
    console.error(`Could not read .env: ${err.message}`);
  }
}

const app = express();
const PORT = process.env.PORT || 5173;

// yt-dlp binary - `yt-dlp` works if it's in PATH, otherwise set a full path.
const YTDLP_PATH = process.env.YTDLP_PATH || 'yt-dlp';

// ffmpeg location - leave empty to rely on system PATH; set explicitly on Windows if needed.
const FFMPEG_LOCATION = process.env.FFMPEG_LOCATION || '';

// YouTube cookies - COOKIES_FILE takes priority over browser extraction.
const COOKIES_FILE = process.env.COOKIES_FILE || '';
const COOKIES_FROM_BROWSER = process.env.COOKIES_FROM_BROWSER || '';

// Instagram can use dedicated cookies, but falls back to the generic settings for compatibility.
const INSTAGRAM_COOKIES_FILE = process.env.INSTAGRAM_COOKIES_FILE || COOKIES_FILE || '';
const INSTAGRAM_COOKIES_FROM_BROWSER =
  process.env.INSTAGRAM_COOKIES_FROM_BROWSER || COOKIES_FROM_BROWSER || '';

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

app.get('/', (_req, res) => res.redirect('/youtube'));
app.get('/youtube', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});
app.get('/instagram', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.sendFile(path.join(__dirname, 'public', 'instagram.html'));
});

function isValidYouTubeUrl(url) {
  try {
    const parsed = new URL(url);
    const validHosts = ['youtube.com', 'www.youtube.com', 'youtu.be', 'm.youtube.com'];
    return validHosts.includes(parsed.hostname);
  } catch {
    return false;
  }
}

function sanitizeFilename(name) {
  return name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, '_')
    .replace(/\.+$/, '')
    .slice(0, 200) || 'video';
}

function stripAnsi(str) {
  return str.replace(/\x1B\[[0-9;]*[mGKHF]/g, '');
}

function buildYtdlpArgs(extraArgs) {
  const args = [...extraArgs, '--no-playlist', '--no-warnings'];
  if (COOKIES_FILE) {
    args.push('--cookies', COOKIES_FILE);
  } else if (COOKIES_FROM_BROWSER) {
    args.push('--cookies-from-browser', COOKIES_FROM_BROWSER);
  }
  if (FFMPEG_LOCATION) {
    args.push('--ffmpeg-location', FFMPEG_LOCATION);
  }
  return args;
}

function cleanupDir(dirPath) {
  if (dirPath && existsSync(dirPath)) {
    rm(dirPath, { recursive: true, force: true }).catch((err) =>
      console.error(`Cleanup dir failed for ${dirPath}:`, err.message)
    );
  }
}

function fetchMediaTitle(url) {
  return new Promise((resolve) => {
    const proc = spawn(YTDLP_PATH, buildYtdlpArgs([
      '--print', 'title',
      '--skip-download',
      url,
    ]), { windowsHide: true });
    let title = '';
    proc.stdout.on('data', (data) => { title += data.toString(); });
    proc.on('close', () => resolve(title.trim() || 'video'));
    proc.on('error', () => resolve('video'));
    const timeout = setTimeout(() => {
      proc.kill();
      resolve('video');
    }, 8000);
    proc.on('close', () => clearTimeout(timeout));
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// Turn raw yt-dlp stderr into something a user can act on. YouTube changes its
// player often, so an out-of-date yt-dlp fails with a bare 403 or a bot check -
// the raw last line alone doesn't tell anyone what to do about it.
function classifyYtdlpError(stderrBuf, fallback = 'Download failed.') {
  const clean = stripAnsi(stderrBuf).trim();
  const lastLine = clean.split('\n').filter((line) => line.trim()).pop() || fallback;

  if (!clean) return fallback;
  if (/yt-dlp not found|failed to start yt-dlp/i.test(clean)) {
    return 'Server is missing yt-dlp. Install it or set YTDLP_PATH.';
  }
  if (/sign in to confirm|not a bot|age.?restricted|confirm your age|login required|use --cookies/i.test(clean)) {
    return 'YouTube requires sign-in for this video. Set COOKIES_FILE or COOKIES_FROM_BROWSER in .env.';
  }
  if (/HTTP Error 403|unable to download video data|nsig extraction failed|page needs to be reloaded|only images are available/i.test(clean)) {
    return 'YouTube rejected the download - this usually means yt-dlp is out of date. Update it (pip install -U yt-dlp) and try again.';
  }
  if (/HTTP Error 429|too many requests|rate.?limit/i.test(clean)) {
    return 'YouTube is rate-limiting this server. Wait a minute and try again.';
  }
  if (/requested format is not available/i.test(clean)) {
    return 'That quality is not available for this video. Try a lower quality.';
  }
  if (/private video|video (is )?unavailable|has been removed|no longer available|not available in your country/i.test(clean)) {
    return 'Video unavailable - it may be private, removed, or region-blocked.';
  }
  if (/ffmpeg|ffprobe|postprocessing|post-processing|conversion failed/i.test(clean)) {
    return 'Media conversion failed. Make sure ffmpeg is installed (or set FFMPEG_LOCATION).';
  }
  if (/timed out|timeout|econnreset|enotfound|connection|network/i.test(clean)) {
    return 'Network error reaching YouTube. Please try again.';
  }

  return lastLine;
}

function attachAbortHandling(req, res, requestState, onAbort) {
  let handled = false;

  const abort = () => {
    if (handled) return;
    handled = true;
    requestState.aborted = true;
    if (requestState.proc && !requestState.proc.killed) requestState.proc.kill('SIGTERM');
    onAbort?.();
  };

  req.on('aborted', abort);
  res.on('close', () => {
    if (!res.writableEnded) abort();
  });
}

async function runDownloadWithRetry({ url, args, attempts, requestState, timeoutMs }) {
  let stderrBuf = '';

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    if (requestState.aborted) return { code: -1, stderrBuf };

    const attemptResult = await new Promise((resolve) => {
      const proc = spawn(YTDLP_PATH, buildYtdlpArgs(args(url)), { windowsHide: true });
      requestState.proc = proc;
      let localErr = '';
      let timedOut = false;
      const timer = timeoutMs
        ? setTimeout(() => {
            timedOut = true;
            if (!proc.killed) proc.kill('SIGTERM');
          }, timeoutMs)
        : null;

      proc.stderr.on('data', (data) => {
        localErr += data.toString();
        if (localErr.length > 2000) localErr = localErr.slice(-2000);
      });

      proc.on('error', (err) => {
        if (timer) clearTimeout(timer);
        const message = err.code === 'ENOENT'
          ? 'yt-dlp not found. Ensure it is installed and in your PATH.'
          : `Failed to start yt-dlp: ${err.message}`;
        resolve({ code: -1, stderr: message, startError: true });
      });

      proc.on('close', (code) => {
        if (timer) clearTimeout(timer);
        const stderr = timedOut ? 'Download timed out.' : localErr;
        resolve({ code: timedOut ? 1 : code, stderr, startError: false });
      });
    });

    stderrBuf = attemptResult.stderr || stderrBuf;
    requestState.proc = null;

    if (attemptResult.startError || attemptResult.code === 0) {
      return { code: attemptResult.code, stderrBuf };
    }

    if (attempt < attempts) {
      const isRateLimited = /HTTP Error 429|rate.?limit|Too Many Requests/i.test(
        attemptResult.stderr || ''
      );
      const base = isRateLimited ? 3000 : 700;
      await sleep(base * Math.pow(2, attempt - 1));
    }
  }

  return { code: 1, stderrBuf };
}

function getVideoFormatString(quality) {
  switch (quality) {
    case '1080p':
      return 'bestvideo[height<=1080][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=1080]+bestaudio/best[height<=1080]';
    case '720p':
      return 'bestvideo[height<=720][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=720]+bestaudio/best[height<=720]';
    case '480p':
      return 'bestvideo[height<=480][ext=mp4]+bestaudio[ext=m4a]/bestvideo[height<=480]+bestaudio/best[height<=480]';
    default:
      return 'bestvideo[ext=mp4]+bestaudio[ext=m4a]/bestvideo+bestaudio/best';
  }
}

const instagramService = createInstagramService({
  ytdlpPath: YTDLP_PATH,
  cookiesFile: INSTAGRAM_COOKIES_FILE,
  cookiesFromBrowser: INSTAGRAM_COOKIES_FROM_BROWSER,
  ffmpegLocation: FFMPEG_LOCATION,
  logger: console,
});

function getAudioContentType(extension) {
  switch ((extension || '').toLowerCase()) {
    case 'm4a':
    case 'aac':
      return 'audio/mp4';
    case 'ogg':
      return 'audio/ogg';
    case 'opus':
      return 'audio/ogg';
    case 'wav':
      return 'audio/wav';
    case 'webm':
      return 'audio/webm';
    case 'mp3':
    default:
      return 'audio/mpeg';
  }
}

async function streamDownloadFile({
  res,
  filePath,
  contentType,
  downloadName,
  onCleanup,
  logLabel,
}) {
  const { size } = await stat(filePath);
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Disposition', contentDisposition(downloadName));
  res.setHeader('Content-Length', size);

  const stream = createReadStream(filePath);
  stream.pipe(res);
  stream.on('close', () => onCleanup?.());
  stream.on('error', (err) => {
    console.error(`${logLabel} stream error:`, err.message);
    onCleanup?.();
  });
}

app.get('/api/info', (req, res) => {
  const { url } = req.query;

  if (!url || !isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: 'Invalid or missing YouTube URL.' });
  }

  const args = buildYtdlpArgs([
    '--print', '%(id)s\t%(title)s',
    '--skip-download',
    url,
  ]);

  const proc = spawn(YTDLP_PATH, args, { windowsHide: true });
  let stdout = '';
  let stderr = '';

  proc.stdout.on('data', (data) => { stdout += data.toString(); });
  proc.stderr.on('data', (data) => {
    stderr += data.toString();
    if (stderr.length > 2000) stderr = stderr.slice(-2000);
  });

  const timeout = setTimeout(() => {
    proc.kill();
    if (!res.headersSent) res.status(504).json({ error: 'Timed out fetching video info.' });
  }, 15000);

  proc.on('error', (err) => {
    clearTimeout(timeout);
    if (!res.headersSent) res.status(500).json({ error: err.message });
  });

  proc.on('close', (code) => {
    clearTimeout(timeout);
    if (res.headersSent) return;
    if (code !== 0) {
      return res.status(500).json({
        error: classifyYtdlpError(stderr, 'Failed to fetch video info.'),
      });
    }
    const line = stdout.trim();
    const tabIdx = line.indexOf('\t');
    const id = tabIdx !== -1 ? line.slice(0, tabIdx) : line;
    const title = tabIdx !== -1 ? line.slice(tabIdx + 1) : 'Unknown title';
    res.json({ id, title });
  });
});

app.get('/api/instagram/info', async (req, res) => {
  const { url } = req.query;

  if (!url || !isValidInstagramVideoUrl(url)) {
    return res.status(400).json({ error: INSTAGRAM_URL_ERROR });
  }

  const requestState = { proc: null, aborted: false };
  const requestId = uuidv4().slice(0, 8);
  attachAbortHandling(req, res, requestState);

  const result = await instagramService.fetchInfo(url, requestState, requestId);

  if (requestState.aborted || result.aborted || res.headersSent) return;
  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }

  res.json({
    id: result.data.id || '',
    title: result.data.title || 'Instagram Reel',
    thumbnail: result.data.thumbnail || '',
    hasAudio: result.data.hasAudio !== false,
    creatorUsername: result.data.creatorUsername || '',
    creatorName: result.data.creatorName || '',
    caption: result.data.caption || '',
    durationSeconds: Number.isFinite(result.data.durationSeconds)
      ? result.data.durationSeconds
      : null,
  });
});

async function handleYouTubeDownload(req, res, { kind, args, outputName, contentType }) {
  const { url } = req.body || {};

  if (!url || !isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: 'Invalid or missing YouTube URL.' });
  }

  // A per-request dir so partial/intermediate files (.part, .f137.mp4, .webm) are removed too.
  const outDir = path.join(os.tmpdir(), `yt-${uuidv4()}`);
  const outFile = path.join(outDir, outputName);
  const requestState = { proc: null, aborted: false };
  attachAbortHandling(req, res, requestState, () => cleanupDir(outDir));

  const title = await fetchMediaTitle(url);
  if (requestState.aborted) return cleanupDir(outDir);

  const result = await runDownloadWithRetry({
    url,
    attempts: 1,
    requestState,
    args: (inputUrl) => [inputUrl, ...args(outDir)],
  });

  if (result.code !== 0) {
    if (!res.headersSent && !requestState.aborted) {
      res.status(500).json({ error: classifyYtdlpError(result.stderrBuf) });
    }
    cleanupDir(outDir);
    return;
  }

  try {
    await streamDownloadFile({
      res,
      filePath: outFile,
      contentType,
      downloadName: `${sanitizeFilename(title)}${path.extname(outputName)}`,
      onCleanup: () => cleanupDir(outDir),
      logLabel: `YouTube ${kind}`,
    });
  } catch {
    if (!res.headersSent) {
      res.status(500).json({ error: `Output file not found after ${kind === 'audio' ? 'conversion' : 'download'}.` });
    }
    cleanupDir(outDir);
  }
}

app.post('/api/download/video', (req, res) => handleYouTubeDownload(req, res, {
  kind: 'video',
  outputName: 'video.mp4',
  contentType: 'video/mp4',
  args: (outDir) => [
    '--format', getVideoFormatString(req.body?.quality || '720p'),
    '--merge-output-format', 'mp4',
    '--output', path.join(outDir, 'video.mp4'),
  ],
}));

app.post('/api/download/audio', (req, res) => handleYouTubeDownload(req, res, {
  kind: 'audio',
  outputName: 'audio.mp3',
  contentType: 'audio/mpeg',
  args: (outDir) => [
    '--extract-audio',
    '--audio-format', 'mp3',
    '--audio-quality', '0',
    '--output', path.join(outDir, 'audio.%(ext)s'),
  ],
}));

app.post('/api/instagram/download/video', async (req, res) => {
  const { url } = req.body || {};

  if (!url || !isValidInstagramVideoUrl(url)) {
    return res.status(400).json({ error: INSTAGRAM_URL_ERROR });
  }

  const outDir = path.join(os.tmpdir(), `reel-${uuidv4()}`);
  const requestState = { proc: null, aborted: false };
  const requestId = uuidv4().slice(0, 8);
  attachAbortHandling(req, res, requestState, () => cleanupDir(outDir));

  const result = await instagramService.downloadVideo(url, outDir, requestState, requestId);

  if (requestState.aborted || result.aborted) {
    cleanupDir(outDir);
    return;
  }

  if (!result.ok) {
    if (!res.headersSent) res.status(result.status).json({ error: result.error });
    cleanupDir(outDir);
    return;
  }

  const downloadedPath = result.data.path;
  const title = result.data.title || 'reel';

  try {
    const filename = `${sanitizeFilename(title)}.mp4`;
    await streamDownloadFile({
      res,
      filePath: downloadedPath,
      contentType: 'video/mp4',
      downloadName: filename,
      onCleanup: () => cleanupDir(outDir),
      logLabel: 'Instagram video',
    });
  } catch {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Output file not found after download.' });
    }
    cleanupDir(outDir);
  }
});

app.post('/api/instagram/download/audio', async (req, res) => {
  const { url } = req.body || {};

  if (!url || !isValidInstagramVideoUrl(url)) {
    return res.status(400).json({ error: INSTAGRAM_URL_ERROR });
  }

  const outDir = path.join(os.tmpdir(), `reel-audio-${uuidv4()}`);
  const requestState = { proc: null, aborted: false };
  const requestId = uuidv4().slice(0, 8);
  attachAbortHandling(req, res, requestState, () => cleanupDir(outDir));

  const result = await instagramService.downloadAudio(url, outDir, requestState, requestId);

  if (requestState.aborted || result.aborted) {
    cleanupDir(outDir);
    return;
  }

  if (!result.ok) {
    if (!res.headersSent) res.status(result.status).json({ error: result.error });
    cleanupDir(outDir);
    return;
  }

  const downloadedPath = result.data.path;
  const extension = result.data.extension || 'mp3';
  const title = result.data.title || 'reel-audio';

  try {
    const filename = `${sanitizeFilename(title)}.${extension}`;
    await streamDownloadFile({
      res,
      filePath: downloadedPath,
      contentType: getAudioContentType(extension),
      downloadName: filename,
      onCleanup: () => cleanupDir(outDir),
      logLabel: 'Instagram audio',
    });
  } catch {
    if (!res.headersSent) {
      res.status(500).json({ error: 'Output audio file not found after download.' });
    }
    cleanupDir(outDir);
  }
});

app.listen(PORT, () => {
  console.log(`YouTube Downloader running at http://localhost:${PORT}`);
  console.log(`Using yt-dlp: ${YTDLP_PATH}`);
  if (FFMPEG_LOCATION) console.log(`Using ffmpeg from: ${FFMPEG_LOCATION}`);
  if (INSTAGRAM_COOKIES_FILE) {
    console.log(`Using Instagram cookies file: ${INSTAGRAM_COOKIES_FILE}`);
  } else if (INSTAGRAM_COOKIES_FROM_BROWSER) {
    console.log(`Using Instagram browser cookies from: ${INSTAGRAM_COOKIES_FROM_BROWSER}`);
  }
});
