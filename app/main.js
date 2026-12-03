// Entry point of the standalone Downloader.exe (bundled by scripts/build-exe.mjs).
// Unpacks the embedded web files, yt-dlp and ffmpeg, starts the server and opens an app window.
// Running `node app/main.js` directly uses the repo files and the tools on PATH instead.
import sea from 'node:sea';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, readdirSync, rmSync, statSync, appendFileSync } from 'node:fs';
import { brotliDecompressSync } from 'node:zlib';
import path from 'node:path';
import { format } from 'node:util';

const PORT = 5174; // fixed so a second launch can find the running instance
const URL_BASE = `http://127.0.0.1:${PORT}`;
const DATA_DIR = path.join(process.env.LOCALAPPDATA || process.cwd(), 'Downloader');
mkdirSync(DATA_DIR, { recursive: true });

// The exe has no console, so keep a small log file for troubleshooting.
const LOG_FILE = path.join(DATA_DIR, 'app.log');
try { if (statSync(LOG_FILE).size > 1_000_000) rmSync(LOG_FILE); } catch { /* no log yet */ }
for (const level of ['log', 'info', 'warn', 'error']) {
  console[level] = (...args) => {
    try { appendFileSync(LOG_FILE, `${new Date().toISOString()} ${level} ${format(...args)}\n`); } catch { /* ignore */ }
  };
}
process.on('uncaughtException', (err) => { console.error('Fatal:', err?.stack || err); process.exit(1); });

function extractAssets() {
  const manifest = JSON.parse(sea.getAsset('manifest.json', 'utf8'));
  const root = path.join(DATA_DIR, `app-${manifest.buildId}`);
  const doneMarker = path.join(root, '.extracted');

  if (!existsSync(doneMarker)) {
    for (const key of manifest.files) {
      const target = path.join(root, ...key.split('/'));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, brotliDecompressSync(Buffer.from(sea.getRawAsset(key))));
    }
    writeFileSync(doneMarker, '');
  }

  // Remove files from older versions of the exe.
  for (const entry of readdirSync(DATA_DIR)) {
    if (entry.startsWith('app-') && entry !== path.basename(root)) {
      rmSync(path.join(DATA_DIR, entry), { recursive: true, force: true });
    }
  }
  return root;
}

async function isServerUp() {
  try {
    const res = await fetch(`${URL_BASE}/youtube`, { signal: AbortSignal.timeout(1500) });
    return res.ok;
  } catch {
    return false;
  }
}

function findBrowser() {
  const pf86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  const pf = process.env.ProgramFiles || 'C:\\Program Files';
  const local = process.env.LOCALAPPDATA || '';
  return [
    path.join(pf86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    path.join(pf, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(pf86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    path.join(local, 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ].find((p) => existsSync(p));
}

// Resolves when the app window is closed.
function openWindow() {
  const browser = findBrowser();
  if (!browser) {
    // shortcut: with no Edge/Chrome we can't tell when the tab closes, so the server keeps running.
    spawn('explorer.exe', [`${URL_BASE}/youtube`], { detached: true, stdio: 'ignore' }).unref();
    return new Promise(() => {});
  }
  // A dedicated profile makes the browser run as its own process, so its exit means the window closed.
  const proc = spawn(browser, [
    `--app=${URL_BASE}/youtube`,
    `--user-data-dir=${path.join(DATA_DIR, 'browser')}`,
    '--window-size=640,860',
    '--no-first-run',
    '--no-default-browser-check',
  ], { stdio: 'ignore' });
  return new Promise((resolve) => {
    proc.on('exit', resolve);
    proc.on('error', (err) => { console.error('Could not open window:', err.message); resolve(); });
  });
}

async function main() {
  // Another copy is already running: just open another window on it.
  if (await isServerUp()) {
    await openWindow();
    return process.exit(0);
  }

  // Optional user settings (cookies etc.), same format as the project's .env.
  const userEnv = path.join(DATA_DIR, '.env');
  if (existsSync(userEnv)) process.loadEnvFile(userEnv);

  if (sea.isSea()) {
    const root = extractAssets();
    process.env.APP_ROOT = root;
    process.env.YTDLP_PATH = path.join(root, 'bin', 'yt-dlp.exe');
    process.env.FFMPEG_LOCATION = path.join(root, 'bin');
    // YouTube breaks old yt-dlp versions often; update the unpacked copy in the background.
    spawn(process.env.YTDLP_PATH, ['-U'], { stdio: 'ignore', windowsHide: true }).on('error', () => {});
  }
  process.env.PORT = String(PORT);

  await import('../server.js');
  for (let i = 0; i < 60 && !(await isServerUp()); i += 1) {
    await new Promise((r) => setTimeout(r, 250));
  }

  await openWindow();
  process.exit(0);
}

main();
