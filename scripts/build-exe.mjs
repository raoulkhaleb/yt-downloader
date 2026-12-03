// Builds dist/Downloader.exe: a Node single-executable app with the web files,
// yt-dlp and ffmpeg embedded (brotli-compressed). Run with: npm run build:exe
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants as zlib } from 'node:zlib';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';
import { inject } from 'postject';
import { rcedit } from 'rcedit';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const WORK = path.join(DIST, 'work');
const VENDOR = path.join(DIST, 'vendor');
const OUT_EXE = path.join(DIST, 'Downloader.exe');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
// yt-dlp's own ffmpeg builds; the "shared" variant keeps the exes small (codecs live in DLLs).
const FFMPEG_URL = 'https://github.com/yt-dlp/FFmpeg-Builds/releases/download/latest/ffmpeg-master-latest-win64-gpl-shared.zip';

async function download(url, dest) {
  if (existsSync(dest)) return;
  console.log(`Downloading ${url}`);
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Download failed (${res.status}): ${url}`);
  writeFileSync(`${dest}.tmp`, Buffer.from(await res.arrayBuffer()));
  copyFileSync(`${dest}.tmp`, dest);
  rmSync(`${dest}.tmp`);
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((e) => e.isFile())
    .map((e) => path.join(e.parentPath, e.name));
}

// PE optional header "Subsystem" field: 3 = console, 2 = GUI (no console window).
function setGuiSubsystem(exePath) {
  const buf = readFileSync(exePath);
  const peOffset = buf.readUInt32LE(0x3c);
  if (buf.toString('latin1', peOffset, peOffset + 4) !== 'PE\0\0') throw new Error('Not a PE file');
  const subsystemOffset = peOffset + 4 + 20 + 68;
  if (buf.readUInt16LE(subsystemOffset) !== 3) throw new Error('Unexpected PE subsystem value');
  buf.writeUInt16LE(2, subsystemOffset);
  writeFileSync(exePath, buf);
}

async function main() {
  if (process.platform !== 'win32') throw new Error('The desktop exe can only be built on Windows.');
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(path.join(WORK, 'assets'), { recursive: true });
  mkdirSync(VENDOR, { recursive: true });

  // 1. Tools to embed.
  const ytdlp = path.join(VENDOR, 'yt-dlp.exe');
  await download(YTDLP_URL, ytdlp);
  const ffmpegZip = path.join(VENDOR, 'ffmpeg.zip');
  await download(FFMPEG_URL, ffmpegZip);
  const ffmpegDir = path.join(VENDOR, 'ffmpeg');
  if (!existsSync(ffmpegDir)) {
    mkdirSync(ffmpegDir);
    execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-xf', ffmpegZip, '-C', ffmpegDir], { stdio: 'inherit' });
  }
  const ffmpegBin = listFiles(ffmpegDir).filter((f) =>
    path.basename(path.dirname(f)) === 'bin' && !/ffplay/i.test(f) && /\.(exe|dll)$/i.test(f));
  if (!ffmpegBin.some((f) => /ffmpeg\.exe$/i.test(f)) || !ffmpegBin.some((f) => /ffprobe\.exe$/i.test(f))) {
    throw new Error('ffmpeg.exe/ffprobe.exe not found in the ffmpeg download.');
  }

  // 2. Bundle the app into one CommonJS file (SEA requires CJS).
  const mainCjs = path.join(WORK, 'main.cjs');
  await esbuild.build({
    entryPoints: [path.join(ROOT, 'app', 'main.js')],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    outfile: mainCjs,
    logLevel: 'warning',
    // server.js only reads import.meta.url when APP_ROOT is unset, which main.js always sets.
    logOverride: { 'empty-import-meta': 'silent' },
  });

  // 3. Compressed assets + manifest.
  const files = [
    ...listFiles(path.join(ROOT, 'public')).map((f) => [`public/${path.relative(path.join(ROOT, 'public'), f).replaceAll('\\', '/')}`, f]),
    ['bin/yt-dlp.exe', ytdlp],
    ...ffmpegBin.map((f) => [`bin/${path.basename(f)}`, f]),
  ];
  const assets = {};
  const hash = createHash('sha256').update(readFileSync(mainCjs));
  for (const [key, source] of files) {
    const data = readFileSync(source);
    hash.update(key).update(data);
    const out = path.join(WORK, 'assets', `${Object.keys(assets).length}.br`);
    writeFileSync(out, brotliCompressSync(data, { params: { [zlib.BROTLI_PARAM_QUALITY]: 7, [zlib.BROTLI_PARAM_SIZE_HINT]: data.length } }));
    assets[key] = out;
    console.log(`  packed ${key}`);
  }
  const manifestPath = path.join(WORK, 'manifest.json');
  writeFileSync(manifestPath, JSON.stringify({ buildId: hash.digest('hex').slice(0, 12), files: Object.keys(assets) }));
  assets['manifest.json'] = manifestPath;

  // 4. SEA blob.
  const configPath = path.join(WORK, 'sea-config.json');
  const blobPath = path.join(WORK, 'sea-prep.blob');
  writeFileSync(configPath, JSON.stringify({ main: mainCjs, output: blobPath, disableExperimentalSEAWarning: true, assets }));
  execFileSync(process.execPath, ['--experimental-sea-config', configPath], { stdio: 'inherit' });

  // 5. Copy node.exe, set icon/metadata, inject the blob, hide the console.
  copyFileSync(process.execPath, OUT_EXE);
  await rcedit(OUT_EXE, {
    icon: path.join(ROOT, 'scripts', 'app.ico'),
    'version-string': { ProductName: 'Downloader', FileDescription: 'Downloader', CompanyName: '', LegalCopyright: '', OriginalFilename: 'Downloader.exe', InternalName: 'Downloader' },
  });
  await inject(OUT_EXE, 'NODE_SEA_BLOB', readFileSync(blobPath), {
    sentinelFuse: 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2',
  });
  setGuiSubsystem(OUT_EXE);

  rmSync(WORK, { recursive: true, force: true });
  const mb = (readFileSync(OUT_EXE).length / 1024 / 1024).toFixed(0);
  console.log(`\nBuilt ${OUT_EXE} (${mb} MB)`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
