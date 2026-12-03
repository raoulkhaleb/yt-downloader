import { readdir } from 'fs/promises';
import path from 'path';
import { spawn } from 'child_process';
import {
  INSTAGRAM_URL_ERROR,
  getInstagramReelUrlDetails,
} from '../public/js/instagram-url.js';

const DEFAULT_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36';
const TITLE_MARKER = '__TITLE__';
const PATH_MARKER = '__PATH__';
const VIDEO_OUTPUT_EXTENSIONS = new Set(['.mp4', '.m4v', '.mov', '.webm']);
const AUDIO_OUTPUT_EXTENSIONS = new Set(['.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.webm']);

function getAllFormats(info) {
  const formats = [];

  if (Array.isArray(info?.formats)) formats.push(...info.formats);

  if (Array.isArray(info?.requested_downloads)) {
    for (const item of info.requested_downloads) {
      if (Array.isArray(item?.requested_formats)) {
        formats.push(...item.requested_formats);
      } else if (item && typeof item === 'object') {
        formats.push(item);
      }
    }
  }

  return formats.filter((format) => format && typeof format === 'object');
}

function stripAnsi(str) {
  return String(str || '').replace(/\x1B\[[0-9;]*[mGKHF]/g, '');
}

function createHandledError(status, code, message) {
  const error = new Error(message);
  error.status = status;
  error.code = code;
  error.handled = true;
  return error;
}

function lastNonEmptyLine(input) {
  return stripAnsi(input)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .pop() || '';
}

function normalizeTitle(rawTitle, fallback = 'Instagram Reel') {
  const value = String(rawTitle || '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.slice(0, 200) || fallback;
}

function compactText(rawValue, maxLength = 240) {
  const value = String(rawValue || '')
    .replace(/\s+/g, ' ')
    .trim();
  return value.slice(0, maxLength);
}

function sanitizeCreatorCandidate(rawValue, maxLength = 120) {
  return compactText(rawValue, maxLength).replace(/^@+/, '');
}

function isNumericCreatorValue(value) {
  return /^\d+$/.test(String(value || '').trim());
}

function looksLikeInstagramUsername(value) {
  const normalized = sanitizeCreatorCandidate(value, 80);
  if (!normalized || isNumericCreatorValue(normalized)) return false;
  return /^[A-Za-z0-9._]+$/.test(normalized);
}

function extractCreatorUsername(info) {
  const candidates = [
    info?.uploader,
    info?.channel,
    info?.uploader_id,
    info?.channel_id,
  ];

  for (const candidate of candidates) {
    if (looksLikeInstagramUsername(candidate)) {
      return sanitizeCreatorCandidate(candidate, 80);
    }
  }

  return '';
}

function extractCreatorName(info, creatorUsername) {
  const candidates = [
    info?.uploader,
    info?.channel,
  ];

  for (const candidate of candidates) {
    const value = compactText(candidate, 120);
    if (!value) continue;
    if (isNumericCreatorValue(value)) continue;
    if (value.replace(/^@+/, '').toLowerCase() === creatorUsername.toLowerCase()) continue;
    if (looksLikeInstagramUsername(value) && !/\s/.test(value)) continue;
    return value;
  }

  return '';
}

function extractCaption(info) {
  const description = compactText(info?.description, 240);
  if (description) {
    return description.split(/\s{2,}|\n/).find(Boolean)?.trim() || description;
  }

  const title = compactText(info?.title, 160);
  if (/^video by\b/i.test(title)) return '';
  return title;
}

function pickThumbnail(info) {
  if (typeof info.thumbnail === 'string' && info.thumbnail.trim()) {
    return info.thumbnail.trim();
  }
  const candidate = Array.isArray(info.thumbnails)
    ? [...info.thumbnails].reverse().find((item) => item?.url)
    : null;
  return candidate?.url || '';
}

function hasVideoFormats(info) {
  if (info?.is_video === true) return true;
  return getAllFormats(info).some((item) => item?.vcodec && item.vcodec !== 'none');
}

function hasAudioFormats(info) {
  return getAllFormats(info).some((item) => {
    if (item?.acodec && item.acodec !== 'none') return true;
    if (item?.audio_ext && item.audio_ext !== 'none') return true;
    return false;
  });
}

function pickPreferredAudioExtension(info) {
  const preferredOrder = ['mp3', 'm4a', 'aac', 'opus', 'ogg', 'wav', 'webm'];
  const extensions = new Set();

  for (const format of getAllFormats(info)) {
    for (const value of [format?.audio_ext, format?.ext]) {
      if (typeof value === 'string' && value && value !== 'none') {
        extensions.add(value.toLowerCase());
      }
    }
  }

  for (const extension of preferredOrder) {
    if (extensions.has(extension)) return extension;
  }

  return 'm4a';
}

function isSingleVideoPost(info) {
  if (!info || typeof info !== 'object') return false;
  if (info._type === 'playlist') return false;
  if (Array.isArray(info.entries) && info.entries.length > 0) return false;
  return hasVideoFormats(info);
}

function isSingleInstagramMediaItem(info) {
  if (!info || typeof info !== 'object') return false;
  if (info._type === 'playlist') return false;
  if (Array.isArray(info.entries) && info.entries.length > 0) return false;
  return true;
}

function extractCanonicalDetails(info, requestedDetails) {
  const candidates = [
    info?.webpage_url,
    info?.original_url,
    info?.display_id && `https://www.instagram.com/reel/${info.display_id}/`,
    info?.id && `https://www.instagram.com/reel/${info.id}/`,
    requestedDetails?.normalizedUrl,
  ].filter(Boolean);

  for (const candidate of candidates) {
    const details = getInstagramReelUrlDetails(candidate);
    if (details) return details;
  }

  return null;
}

function buildInstagramArgs({
  baseArgs,
  cookiesFile,
  cookiesFromBrowser,
  ffmpegLocation,
  userAgent,
}) {
  const args = [
    '--no-playlist',
    '--no-warnings',
    '--retries', '3',
    '--extractor-retries', '3',
    '--fragment-retries', '3',
    '--socket-timeout', '20',
    '--add-header', `User-Agent:${userAgent}`,
    '--add-header', 'Referer:https://www.instagram.com/',
  ];

  if (cookiesFile) {
    args.push('--cookies', cookiesFile);
  } else if (cookiesFromBrowser) {
    args.push('--cookies-from-browser', cookiesFromBrowser);
  }

  if (ffmpegLocation) {
    args.push('--ffmpeg-location', ffmpegLocation);
  }

  return [...args, ...baseArgs];
}

function logInstagram(logger, level, event, details = {}) {
  const sink = logger?.[level] || logger?.log || console.log;
  sink(JSON.stringify({ scope: 'instagram', event, ...details }));
}

function defaultExecuteCommand({
  ytdlpPath,
  args,
  requestState,
  timeoutMs,
}) {
  return new Promise((resolve) => {
    const proc = spawn(ytdlpPath, args, { windowsHide: true });
    requestState.proc = proc;
    let stdout = '';
    let stderr = '';
    let timedOut = false;

    const timer = timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          if (!proc.killed) proc.kill('SIGTERM');
        }, timeoutMs)
      : null;

    proc.stdout.on('data', (data) => {
      stdout += data.toString();
      if (stdout.length > 1024 * 1024) {
        stdout = stdout.slice(-1024 * 1024);
      }
    });

    proc.stderr.on('data', (data) => {
      stderr += data.toString();
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });

    proc.on('error', (error) => {
      if (timer) clearTimeout(timer);
      const message = error.code === 'ENOENT'
        ? 'yt-dlp not found. Ensure it is installed and in your PATH.'
        : `Failed to start yt-dlp: ${error.message}`;
      resolve({ code: -1, stdout: '', stderr: message });
    });

    proc.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({
        code: timedOut ? 1 : code,
        stdout: stdout.trim(),
        stderr: timedOut ? 'Download timed out.' : stderr.trim(),
      });
    });
  });
}

function mapInstagramStatus(errorMessage) {
  if (errorMessage === INSTAGRAM_URL_ERROR) return 400;
  if (/not a reel|no downloadable video/i.test(errorMessage)) return 422;
  if (/private|requires instagram login/i.test(errorMessage)) return 403;
  if (/not found|deleted|expired/i.test(errorMessage)) return 404;
  if (/rate-limiting/i.test(errorMessage)) return 429;
  if (/timed out/i.test(errorMessage)) return 504;
  return 502;
}

export function classifyInstagramYtdlpError(stderrBuf) {
  const clean = stripAnsi(stderrBuf).trim();
  const lower = clean.toLowerCase();
  const lastLine = lastNonEmptyLine(clean) || 'Instagram download failed.';

  if (!clean) return 'Instagram download failed.';
  if (/yt-dlp not found|failed to start yt-dlp/i.test(clean)) {
    return 'Server is missing yt-dlp. Install it or set YTDLP_PATH.';
  }
  if (/unsupported url|invalid url/i.test(clean)) return INSTAGRAM_URL_ERROR;
  if (/not a reel/i.test(clean)) return 'That Instagram link is not a reel.';
  if (/no downloadable video|no video formats/i.test(clean)) {
    return 'This reel has no downloadable video.';
  }
  if (/no audio|audio.*not available|requested format is not available/i.test(clean)) {
    return 'This reel has no audio track available.';
  }
  if (/private|login required|sign in|use --cookies|requested content is unavailable/i.test(clean)) {
    return 'This reel is private or requires Instagram login/cookies.';
  }
  if (/429|too many requests|rate.?limit|please wait a few minutes/i.test(clean)) {
    return 'Instagram is rate-limiting requests. Please wait a minute and try again.';
  }
  if (/404|not found|deleted|no longer available|is unavailable/i.test(clean)) {
    return 'Reel not found - the link may be wrong, expired, or deleted.';
  }
  if (/timed out|timeout|network|connection|temporarily unavailable|reset by peer|econnreset|enotfound/i.test(lower)) {
    return 'Network error reaching Instagram. Please try again.';
  }
  if (/ffmpeg|ffprobe|postprocessing|post-processing|conversion failed|error while converting/i.test(lower)) {
    return 'Audio conversion failed.';
  }

  return lastLine;
}

function isTerminalInstagramError(stderrBuf) {
  const classified = classifyInstagramYtdlpError(stderrBuf);
  return (
    classified === INSTAGRAM_URL_ERROR
    || /not a reel|no downloadable video|no audio track|private|requires instagram login|not found|missing yt-dlp/i.test(classified)
  );
}

function parseYtdlpJson(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    throw createHandledError(502, 'BAD_JSON', 'Could not parse Instagram metadata.');
  }
}

export function mapInstagramInfo(info, requestedDetails) {
  if (!info || typeof info !== 'object') {
    throw createHandledError(502, 'BAD_INFO', 'Instagram returned invalid metadata.');
  }

  const canonicalDetails = extractCanonicalDetails(info, requestedDetails);
  const extractorKey = String(info.extractor_key || info.extractor || '').toLowerCase();
  const isDirectReel = canonicalDetails?.kind === 'directReel' || canonicalDetails?.kind === 'shareReel';
  const isInstagramSingleItem = extractorKey === 'instagram' && isSingleInstagramMediaItem(info);
  const isInstagramSingleVideo = extractorKey === 'instagram' && isSingleVideoPost(info);
  const isReel = requestedDetails.kind !== 'postLike'
    ? Boolean(canonicalDetails)
    // Instagram often exposes Reel pages under /p/<id>/ in extractor metadata.
    // In that case the path alone is not enough; accept the URL when the
    // Instagram extractor returns a single downloadable video item.
    : isDirectReel || isInstagramSingleItem;

  if (!isReel) {
    throw createHandledError(422, 'NOT_REEL', 'That Instagram link is not a reel.');
  }

  if (!isSingleVideoPost(info)) {
    throw createHandledError(422, 'NO_VIDEO', 'This reel has no downloadable video.');
  }

  const id = String(info.display_id || info.id || requestedDetails.shortcode || '').trim();
  const creatorUsername = extractCreatorUsername(info);
  const creatorName = extractCreatorName(info, creatorUsername);
  const caption = extractCaption(info);
  return {
    id,
    title: normalizeTitle(info.title || info.description || id || 'Instagram Reel'),
    thumbnail: pickThumbnail(info),
    canonicalUrl: canonicalDetails?.normalizedUrl || requestedDetails.normalizedUrl,
    hasAudio: hasAudioFormats(info),
    preferredAudioExt: pickPreferredAudioExtension(info),
    creatorUsername,
    creatorName,
    caption,
    durationSeconds: Number.isFinite(info?.duration) ? Number(info.duration) : null,
  };
}

function parseDownloadOutput(stdout, fallbackTitle) {
  const lines = String(stdout || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const title = lines
    .find((line) => line.startsWith(TITLE_MARKER))
    ?.slice(TITLE_MARKER.length)
    .trim();

  const filePath = lines
    .find((line) => line.startsWith(PATH_MARKER))
    ?.slice(PATH_MARKER.length)
    .trim();

  return {
    title: normalizeTitle(title, fallbackTitle),
    filePath: filePath || '',
  };
}

async function findDownloadedFile(outDir, outputExtensions) {
  const entries = await readdir(outDir, { withFileTypes: true });
  const file = entries.find((entry) => {
    if (!entry.isFile()) return false;
    return outputExtensions.has(path.extname(entry.name).toLowerCase());
  });
  return file ? path.join(outDir, file.name) : '';
}

function shouldFallbackToNativeAudio(stderrBuf) {
  const clean = stripAnsi(stderrBuf).toLowerCase();
  return /ffmpeg|ffprobe|postprocessing|post-processing|conversion failed|error while converting/i.test(clean);
}

function formatSelectionForAudioDownload(preferredAudioExt) {
  if (preferredAudioExt === 'm4a') return 'bestaudio[ext=m4a]/bestaudio[acodec!=none]/bestaudio/best';
  return `bestaudio[ext=${preferredAudioExt}]/bestaudio[ext=m4a]/bestaudio[acodec!=none]/bestaudio/best`;
}

export function createInstagramService({
  executeCommand = defaultExecuteCommand,
  ytdlpPath = 'yt-dlp',
  cookiesFile = '',
  cookiesFromBrowser = '',
  ffmpegLocation = '',
  userAgent = DEFAULT_USER_AGENT,
  logger = console,
  now = () => Date.now(),
  cacheTtlMs = 60_000,
} = {}) {
  const infoCache = new Map();

  function getCachedInfo(cacheKey) {
    const entry = infoCache.get(cacheKey);
    if (!entry) return null;
    if (entry.expiresAt <= now()) {
      infoCache.delete(cacheKey);
      return null;
    }
    return entry.data;
  }

  function setCachedInfo(cacheKey, data) {
    infoCache.set(cacheKey, {
      data,
      expiresAt: now() + cacheTtlMs,
    });
  }

  async function runWithRetry({
    mode,
    requestId,
    normalizedUrl,
    requestState,
    timeoutMs,
    attempts,
    baseArgs,
  }) {
    let lastResult = { code: 1, stdout: '', stderr: '' };

    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (requestState.aborted) return { code: -1, stdout: '', stderr: '' };

      logInstagram(logger, 'info', `${mode}.attempt`, {
        requestId,
        attempt,
        url: normalizedUrl,
      });

      lastResult = await executeCommand({
        ytdlpPath,
        args: buildInstagramArgs({
          baseArgs,
          cookiesFile,
          cookiesFromBrowser,
          ffmpegLocation,
          userAgent,
        }),
        requestState,
        timeoutMs,
        requestId,
        mode,
        normalizedUrl,
      });

      requestState.proc = null;

      if (lastResult.code === 0) return lastResult;
      if (isTerminalInstagramError(lastResult.stderr)) return lastResult;
      if (attempt < attempts) {
        const message = classifyInstagramYtdlpError(lastResult.stderr);
        const delayMs = /rate-limiting/i.test(message)
          ? 4_000 * Math.pow(2, attempt - 1)
          : 900 * Math.pow(2, attempt - 1);
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }
    }

    return lastResult;
  }

  async function fetchInfo(url, requestState = { proc: null, aborted: false }, requestId = 'unknown') {
    const details = getInstagramReelUrlDetails(url);
    if (!details) {
      return { ok: false, status: 400, error: INSTAGRAM_URL_ERROR };
    }

    const cached = getCachedInfo(details.normalizedUrl);
    if (cached) {
      logInstagram(logger, 'info', 'info.cache_hit', {
        requestId,
        url: details.normalizedUrl,
      });
      return { ok: true, data: cached };
    }

    const result = await runWithRetry({
      mode: 'info',
      requestId,
      normalizedUrl: details.normalizedUrl,
      requestState,
      timeoutMs: 30_000,
      attempts: 3,
      baseArgs: ['--dump-single-json', '--skip-download', details.normalizedUrl],
    });

    if (requestState.aborted) return { ok: false, aborted: true };

    if (result.code !== 0) {
      const error = classifyInstagramYtdlpError(result.stderr);
      logInstagram(logger, 'warn', 'info.failed', {
        requestId,
        url: details.normalizedUrl,
        error,
      });
      return {
        ok: false,
        status: mapInstagramStatus(error),
        error,
      };
    }

    try {
      const mapped = mapInstagramInfo(parseYtdlpJson(result.stdout), details);
      setCachedInfo(details.normalizedUrl, mapped);
      return { ok: true, data: mapped };
    } catch (error) {
      const message = error?.handled ? error.message : 'Instagram metadata validation failed.';
      return {
        ok: false,
        status: error?.handled ? error.status : 502,
        error: message,
      };
    }
  }

  async function ensureInfo(url, requestState, requestId) {
    const details = getInstagramReelUrlDetails(url);
    if (!details) {
      return { ok: false, status: 400, error: INSTAGRAM_URL_ERROR };
    }

    const cached = getCachedInfo(details.normalizedUrl);
    if (cached) return { ok: true, data: cached, details };

    const infoResult = await fetchInfo(details.normalizedUrl, requestState, requestId);
    if (!infoResult.ok) return infoResult;
    return { ok: true, data: infoResult.data, details };
  }

  async function downloadVideo(
    url,
    outDir,
    requestState = { proc: null, aborted: false },
    requestId = 'unknown',
  ) {
    const infoResult = await ensureInfo(url, requestState, requestId);
    if (!infoResult.ok) return infoResult;
    const { details, data: infoForTitle } = infoResult;

    const result = await runWithRetry({
      mode: 'download',
      requestId,
      normalizedUrl: details.normalizedUrl,
      requestState,
      timeoutMs: 120_000,
      attempts: 3,
      baseArgs: [
        '--no-part',
        '--output', path.join(outDir, '%(id)s.%(ext)s'),
        '--merge-output-format', 'mp4',
        '--remux-video', 'mp4',
        '--print', `before_dl:${TITLE_MARKER}%(title)s`,
        '--print', `after_move:${PATH_MARKER}%(filepath)s`,
        details.normalizedUrl,
      ],
    });

    if (requestState.aborted) return { ok: false, aborted: true };

    if (result.code !== 0) {
      const error = classifyInstagramYtdlpError(result.stderr);
      logInstagram(logger, 'warn', 'download.failed', {
        requestId,
        url: details.normalizedUrl,
        error,
      });
      return {
        ok: false,
        status: mapInstagramStatus(error),
        error,
      };
    }

    const parsed = parseDownloadOutput(
      result.stdout,
      infoForTitle?.title || details.shortcode || 'Instagram Reel',
    );
    const downloadedPath = parsed.filePath || await findDownloadedFile(outDir, VIDEO_OUTPUT_EXTENSIONS);

    if (!downloadedPath) {
      return {
        ok: false,
        status: 500,
        error: 'Output file not found after download.',
      };
    }

    return {
      ok: true,
      data: {
        path: downloadedPath,
        title: parsed.title,
      },
    };
  }

  async function downloadAudio(
    url,
    outDir,
    requestState = { proc: null, aborted: false },
    requestId = 'unknown',
  ) {
    const infoResult = await ensureInfo(url, requestState, requestId);
    if (!infoResult.ok) return infoResult;

    const { details, data: infoForTitle } = infoResult;
    if (!infoForTitle.hasAudio) {
      return {
        ok: false,
        status: 422,
        error: 'This reel has no audio track available.',
      };
    }

    const outputTemplate = path.join(outDir, '%(id)s.%(ext)s');
    const audioSelection = formatSelectionForAudioDownload(infoForTitle.preferredAudioExt);

    const mp3Result = await runWithRetry({
      mode: 'audio',
      requestId,
      normalizedUrl: details.normalizedUrl,
      requestState,
      timeoutMs: 120_000,
      attempts: 2,
      baseArgs: [
        '--no-part',
        '--format', audioSelection,
        '--extract-audio',
        '--audio-format', 'mp3',
        '--audio-quality', '0',
        '--output', outputTemplate,
        '--print', `before_dl:${TITLE_MARKER}%(title)s`,
        '--print', `after_move:${PATH_MARKER}%(filepath)s`,
        details.normalizedUrl,
      ],
    });

    if (requestState.aborted) return { ok: false, aborted: true };

    let finalResult = mp3Result;
    let finalExtension = 'mp3';

    if (mp3Result.code !== 0 && shouldFallbackToNativeAudio(mp3Result.stderr)) {
      logInstagram(logger, 'warn', 'audio.fallback_native', {
        requestId,
        url: details.normalizedUrl,
        error: classifyInstagramYtdlpError(mp3Result.stderr),
      });

      finalResult = await runWithRetry({
        mode: 'audio_fallback',
        requestId,
        normalizedUrl: details.normalizedUrl,
        requestState,
        timeoutMs: 120_000,
        attempts: 2,
        baseArgs: [
          '--no-part',
          '--format', audioSelection,
          '--output', outputTemplate,
          '--print', `before_dl:${TITLE_MARKER}%(title)s`,
          '--print', `after_move:${PATH_MARKER}%(filepath)s`,
          details.normalizedUrl,
        ],
      });
      finalExtension = infoForTitle.preferredAudioExt || 'm4a';
    }

    if (requestState.aborted) return { ok: false, aborted: true };

    if (finalResult.code !== 0) {
      const error = classifyInstagramYtdlpError(finalResult.stderr);
      logInstagram(logger, 'warn', 'audio.failed', {
        requestId,
        url: details.normalizedUrl,
        error,
      });
      return {
        ok: false,
        status: mapInstagramStatus(error),
        error,
      };
    }

    const parsed = parseDownloadOutput(
      finalResult.stdout,
      infoForTitle?.title || details.shortcode || 'Instagram Reel',
    );
    const downloadedPath = parsed.filePath || await findDownloadedFile(outDir, AUDIO_OUTPUT_EXTENSIONS);

    if (!downloadedPath) {
      return {
        ok: false,
        status: 500,
        error: 'Output audio file not found after download.',
      };
    }

    const actualExtension = path.extname(downloadedPath).slice(1).toLowerCase() || finalExtension;
    return {
      ok: true,
      data: {
        path: downloadedPath,
        title: parsed.title,
        extension: actualExtension,
      },
    };
  }

  return {
    fetchInfo,
    downloadVideo,
    downloadAudio,
  };
}
