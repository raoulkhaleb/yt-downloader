import express from 'express';
import { spawn } from 'child_process';
import { createReadStream, unlink, existsSync } from 'fs';
import { stat } from 'fs/promises';
import path from 'path';
import os from 'os';
import { v4 as uuidv4 } from 'uuid';
import cors from 'cors';
import helmet from 'helmet';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const app = express();
const PORT = process.env.PORT || 5173;

// yt-dlp binary — 'yt-dlp' works if it's in PATH, otherwise set full path:
// const YTDLP_PATH = 'C:\\Users\\RAF\\AppData\\Local\\Programs\\Python\\Python311\\Scripts\\yt-dlp.exe';
const YTDLP_PATH = process.env.YTDLP_PATH || 'yt-dlp';

// ffmpeg location — leave empty to rely on system PATH (correct for Linux); set explicitly on Windows if needed
const FFMPEG_LOCATION = process.env.FFMPEG_LOCATION || '';

// Cookie auth — on a server use COOKIES_FILE (path to a Netscape cookies.txt exported via yt-dlp);
// locally use COOKIES_FROM_BROWSER (chrome, edge, firefox). COOKIES_FILE takes priority.
const COOKIES_FILE = process.env.COOKIES_FILE || '';
const COOKIES_FROM_BROWSER = process.env.COOKIES_FROM_BROWSER || '';

// ── Middleware ────────────────────────────────────────────────────────────────

app.use(helmet({ contentSecurityPolicy: false }));
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// ── Helpers ───────────────────────────────────────────────────────────────────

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

function cleanupFile(filePath) {
  if (filePath && existsSync(filePath)) {
    unlink(filePath, (err) => {
      if (err) console.error(`Cleanup failed for ${filePath}:`, err.message);
    });
  }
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

function fetchVideoTitle(url) {
  return new Promise((resolve) => {
    const proc = spawn(YTDLP_PATH, buildYtdlpArgs([
      '--print', 'title',
      '--skip-download',
      url
    ]));
    let title = '';
    proc.stdout.on('data', (d) => { title += d.toString(); });
    proc.on('close', () => resolve(title.trim() || 'video'));
    proc.on('error', () => resolve('video'));
    const timeout = setTimeout(() => { proc.kill(); resolve('video'); }, 8000);
    proc.on('close', () => clearTimeout(timeout));
  });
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

// ── GET /api/info ─────────────────────────────────────────────────────────────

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

  const proc = spawn(YTDLP_PATH, args);
  let stdout = '';
  let stderr = '';

  proc.stdout.on('data', (d) => { stdout += d.toString(); });
  proc.stderr.on('data', (d) => {
    stderr += d.toString();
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
      const lastLine = stripAnsi(stderr).trim().split('\n').pop() || 'Failed to fetch video info.';
      return res.status(500).json({ error: lastLine });
    }
    const line = stdout.trim();
    const tabIdx = line.indexOf('\t');
    const id = tabIdx !== -1 ? line.slice(0, tabIdx) : line;
    const title = tabIdx !== -1 ? line.slice(tabIdx + 1) : 'Unknown title';
    res.json({ id, title });
  });
});

// ── POST /api/download/video ──────────────────────────────────────────────────

app.post('/api/download/video', async (req, res) => {
  const { url, quality = '720p' } = req.body || {};

  if (!url || !isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: 'Invalid or missing YouTube URL.' });
  }

  const tempFile = path.join(os.tmpdir(), `${uuidv4()}.mp4`);
  let ytdlpProc = null;
  let headersSent = false;

  // Kill yt-dlp and clean up if the client disconnects early
  req.on('close', () => {
    if (ytdlpProc && !ytdlpProc.killed) ytdlpProc.kill('SIGTERM');
    cleanupFile(tempFile);
  });

  let title = 'video';
  try {
    title = await fetchVideoTitle(url);
  } catch {
    // non-fatal — fall back to 'video'
  }

  const formatStr = getVideoFormatString(quality);
  const args = buildYtdlpArgs([
    url,
    '--format', formatStr,
    '--merge-output-format', 'mp4',
    '--output', tempFile,
  ]);

  ytdlpProc = spawn(YTDLP_PATH, args);

  let stderrBuf = '';
  ytdlpProc.stderr.on('data', (d) => {
    stderrBuf += d.toString();
    // Keep only last 2000 chars to avoid unbounded memory
    if (stderrBuf.length > 2000) stderrBuf = stderrBuf.slice(-2000);
  });

  ytdlpProc.on('error', (err) => {
    if (!headersSent) {
      headersSent = true;
      const msg = err.code === 'ENOENT'
        ? 'yt-dlp not found. Ensure it is installed and in your PATH.'
        : `Failed to start yt-dlp: ${err.message}`;
      res.status(500).json({ error: msg });
    }
    cleanupFile(tempFile);
  });

  ytdlpProc.on('close', async (code) => {
    if (code !== 0) {
      if (!headersSent) {
        headersSent = true;
        const lastLine = stripAnsi(stderrBuf).trim().split('\n').pop() || 'Download failed.';
        res.status(500).json({ error: lastLine });
      }
      cleanupFile(tempFile);
      return;
    }

    try {
      const { size } = await stat(tempFile);
      const filename = `${sanitizeFilename(title)}.mp4`;

      headersSent = true;
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', size);

      const stream = createReadStream(tempFile);
      stream.pipe(res);
      stream.on('close', () => cleanupFile(tempFile));
      stream.on('error', (err) => {
        console.error('Stream error:', err.message);
        cleanupFile(tempFile);
      });
    } catch (err) {
      if (!headersSent) {
        headersSent = true;
        res.status(500).json({ error: 'Output file not found after download.' });
      }
      cleanupFile(tempFile);
    }
  });
});

// ── POST /api/download/audio ──────────────────────────────────────────────────

app.post('/api/download/audio', async (req, res) => {
  const { url } = req.body || {};

  if (!url || !isValidYouTubeUrl(url)) {
    return res.status(400).json({ error: 'Invalid or missing YouTube URL.' });
  }

  // yt-dlp with --extract-audio appends the final extension itself,
  // so we use %(ext)s in the template and resolve the actual path after.
  const tempBase = path.join(os.tmpdir(), uuidv4());
  const tempOutputTemplate = tempBase + '.%(ext)s';
  const expectedMp3 = tempBase + '.mp3';
  let ytdlpProc = null;
  let headersSent = false;

  req.on('close', () => {
    if (ytdlpProc && !ytdlpProc.killed) ytdlpProc.kill('SIGTERM');
    cleanupFile(expectedMp3);
  });

  let title = 'audio';
  try {
    title = await fetchVideoTitle(url);
  } catch {
    // non-fatal
  }

  const args = buildYtdlpArgs([
    url,
    '--extract-audio',
    '--audio-format', 'mp3',
    '--audio-quality', '0',
    '--output', tempOutputTemplate,
  ]);

  ytdlpProc = spawn(YTDLP_PATH, args);

  let stderrBuf = '';
  ytdlpProc.stderr.on('data', (d) => {
    stderrBuf += d.toString();
    if (stderrBuf.length > 2000) stderrBuf = stderrBuf.slice(-2000);
  });

  ytdlpProc.on('error', (err) => {
    if (!headersSent) {
      headersSent = true;
      const msg = err.code === 'ENOENT'
        ? 'yt-dlp not found. Ensure it is installed and in your PATH.'
        : `Failed to start yt-dlp: ${err.message}`;
      res.status(500).json({ error: msg });
    }
    cleanupFile(expectedMp3);
  });

  ytdlpProc.on('close', async (code) => {
    if (code !== 0) {
      if (!headersSent) {
        headersSent = true;
        const lastLine = stripAnsi(stderrBuf).trim().split('\n').pop() || 'Download failed.';
        res.status(500).json({ error: lastLine });
      }
      cleanupFile(expectedMp3);
      return;
    }

    try {
      const { size } = await stat(expectedMp3);
      const filename = `${sanitizeFilename(title)}.mp3`;

      headersSent = true;
      res.setHeader('Content-Type', 'audio/mpeg');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Content-Length', size);

      const stream = createReadStream(expectedMp3);
      stream.pipe(res);
      stream.on('close', () => cleanupFile(expectedMp3));
      stream.on('error', (err) => {
        console.error('Stream error:', err.message);
        cleanupFile(expectedMp3);
      });
    } catch (err) {
      if (!headersSent) {
        headersSent = true;
        res.status(500).json({ error: 'Output file not found after conversion.' });
      }
      cleanupFile(expectedMp3);
    }
  });
});

// ── Start ─────────────────────────────────────────────────────────────────────

app.listen(PORT, () => {
  console.log(`YouTube Downloader running at http://localhost:${PORT}`);
  console.log(`Using yt-dlp: ${YTDLP_PATH}`);
  if (FFMPEG_LOCATION) console.log(`Using ffmpeg from: ${FFMPEG_LOCATION}`);
});
