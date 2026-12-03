import {
  INSTAGRAM_URL_ERROR,
  getInstagramReelUrlDetails,
} from './instagram-url.js';
import { readError, saveDownload } from './download.js';

const DOWNLOAD_TIMEOUT_MS = 180_000;
const INFO_TIMEOUT_MS = 20_000;

const state = {
  isDownloading: false,
  activeMode: null,
  downloadController: null,
  infoController: null,
  downloadTimer: null,
  infoTimer: null,
  debounceTimer: null,
  previewRequestId: 0,
  lastInfoUrl: '',
  lastHasAudio: true,
  previewLoaded: false,
};

const elements = {
  urlInput: document.getElementById('urlInput'),
  btnVideo: document.getElementById('btnVideo'),
  btnAudio: document.getElementById('btnAudio'),
  progressArea: document.getElementById('progressArea'),
  statusText: document.getElementById('statusText'),
  errorBox: document.getElementById('errorBox'),
  successBox: document.getElementById('successBox'),
  preview: document.getElementById('preview'),
  previewTitle: document.getElementById('previewTitle'),
};

function normalizeCreatorUsername(value) {
  const compact = String(value || '').replace(/^@+/, '').trim();
  return compact ? `@${compact}` : '@instagram';
}

function setPreviewLoading(isLoading) {
  elements.preview.classList.toggle('loading', isLoading);
  elements.previewTitle.classList.toggle('loading', isLoading);
}

function setAudioAvailability(hasAudio) {
  state.lastHasAudio = hasAudio !== false;
  elements.btnAudio.disabled = state.isDownloading || !state.lastHasAudio;
  elements.btnAudio.title = state.lastHasAudio
    ? 'Download audio as MP3'
    : 'This reel has no detectable audio track.';
}

function setActiveMode(mode = null) {
  state.activeMode = mode;
  elements.btnVideo.classList.toggle('is-active', mode === 'video');
  elements.btnAudio.classList.toggle('is-active', mode === 'audio');
}

function showError(message) {
  elements.errorBox.textContent = message;
  elements.errorBox.classList.add('visible');
  elements.successBox.classList.remove('visible');
}

function showSuccess(filename) {
  elements.successBox.textContent = `Done. Saving "${filename}"`;
  elements.successBox.classList.add('visible');
  elements.errorBox.classList.remove('visible');
}

function clearMessages() {
  elements.errorBox.classList.remove('visible');
  elements.successBox.classList.remove('visible');
}

function showPreviewSkeleton() {
  state.previewLoaded = false;
  elements.preview.classList.add('visible');
  setPreviewLoading(true);
  elements.previewTitle.textContent = 'Fetching creator...';
}

function hidePreview() {
  elements.preview.classList.remove('visible');
  setPreviewLoading(false);
  state.previewLoaded = false;
  state.lastInfoUrl = '';
  setAudioAvailability(true);
}

function renderPreviewData(payload) {
  state.previewLoaded = true;
  elements.preview.classList.add('visible');
  setPreviewLoading(false);

  const creatorUsername = normalizeCreatorUsername(payload.creatorUsername);
  const displayText = creatorUsername !== '@instagram'
    ? creatorUsername
    : payload.title || payload.creatorName || 'Instagram Reel';

  elements.previewTitle.textContent = displayText;
  setAudioAvailability(payload.hasAudio !== false);
}

function renderPreviewFallback() {
  state.previewLoaded = false;
  elements.preview.classList.add('visible');
  setPreviewLoading(false);
  elements.previewTitle.textContent = 'Instagram Reel';
  setAudioAvailability(true);
}

function getLoadingMessage(mode) {
  if (mode === 'audio') return 'Downloading audio and converting to MP3...';
  return 'Downloading reel video...';
}

function setLoading(isLoading, mode = null) {
  state.isDownloading = isLoading;
  elements.btnVideo.disabled = isLoading;
  elements.btnAudio.disabled = isLoading || !state.lastHasAudio;
  elements.progressArea.classList.toggle('hidden', !isLoading);
  elements.statusText.textContent = isLoading ? getLoadingMessage(mode) : 'Processing...';
  elements.btnVideo.querySelector('span').textContent = isLoading && mode === 'video' ? 'Downloading MP4…' : 'Download MP4';
  elements.btnAudio.querySelector('span').textContent = isLoading && mode === 'audio' ? 'Downloading MP3…' : 'Download MP3';
  setActiveMode(isLoading ? mode : null);
}

function startTimedAbort(controllerKey, timerKey, timeoutMs) {
  clearTimeout(state[timerKey]);
  state[timerKey] = setTimeout(() => {
    const controller = state[controllerKey];
    if (controller) controller.abort(new DOMException('Request timed out', 'AbortError'));
  }, timeoutMs);
}

function stopTimedAbort(timerKey) {
  clearTimeout(state[timerKey]);
  state[timerKey] = null;
}

async function startDownload(mode) {
  if (state.isDownloading) return;

  clearMessages();
  const details = getInstagramReelUrlDetails(elements.urlInput.value);
  if (!details) {
    showError(INSTAGRAM_URL_ERROR);
    return;
  }

  if (mode === 'audio' && state.lastHasAudio === false && details.normalizedUrl === state.lastInfoUrl) {
    showError('This reel has no audio track available.');
    return;
  }

  elements.urlInput.value = details.normalizedUrl;
  if (state.infoController) {
    state.infoController.abort();
    if (!state.previewLoaded) renderPreviewFallback();
  }

  state.downloadController = new AbortController();
  startTimedAbort('downloadController', 'downloadTimer', DOWNLOAD_TIMEOUT_MS);
  setLoading(true, mode);

  try {
    const endpoint = mode === 'audio'
      ? '/api/instagram/download/audio'
      : '/api/instagram/download/video';
    const response = await fetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: state.downloadController.signal,
      body: JSON.stringify({ url: details.normalizedUrl }),
    });

    if (!response.ok) throw new Error(await readError(response));

    const filename = await saveDownload(
      response,
      mode === 'audio' ? 'reel-audio.mp3' : 'reel.mp4',
    );
    showSuccess(filename);
  } catch (error) {
    if (error?.name === 'AbortError') {
      showError('The reel request took too long and was cancelled. Please try again.');
    } else {
      showError(error?.message || 'Unexpected error while processing the reel.');
    }
  } finally {
    stopTimedAbort('downloadTimer');
    state.downloadController = null;
    setLoading(false);
  }
}

async function fetchPreview(normalizedUrl, requestId) {
  state.infoController = new AbortController();
  startTimedAbort('infoController', 'infoTimer', INFO_TIMEOUT_MS);

  try {
    const response = await fetch(`/api/instagram/info?url=${encodeURIComponent(normalizedUrl)}`, {
      signal: state.infoController.signal,
      cache: 'no-store',
    });

    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      throw new Error(payload?.error || `Server error (${response.status}).`);
    }

    if (requestId !== state.previewRequestId) return;

    state.lastInfoUrl = normalizedUrl;
    renderPreviewData(payload);
  } catch (error) {
    if (requestId !== state.previewRequestId) return;
    if (error?.name === 'AbortError') return;
    renderPreviewFallback();
  } finally {
    if (requestId === state.previewRequestId) {
      stopTimedAbort('infoTimer');
      state.infoController = null;
    }
  }
}

function queuePreviewFetch() {
  clearMessages();
  clearTimeout(state.debounceTimer);

  const details = getInstagramReelUrlDetails(elements.urlInput.value);
  if (!details) {
    if (state.infoController) state.infoController.abort();
    hidePreview();
    return;
  }

  if (details.normalizedUrl === state.lastInfoUrl && state.previewLoaded) return;

  showPreviewSkeleton();

  const requestId = ++state.previewRequestId;
  state.debounceTimer = setTimeout(() => {
    if (state.infoController) state.infoController.abort();
    fetchPreview(details.normalizedUrl, requestId);
  }, 350);
}

elements.btnVideo.addEventListener('click', () => startDownload('video'));
elements.btnAudio.addEventListener('click', () => startDownload('audio'));
elements.urlInput.addEventListener('input', queuePreviewFetch);
document.getElementById('btnPaste').addEventListener('click', async () => {
  try {
    elements.urlInput.value = (await navigator.clipboard.readText()).trim();
    queuePreviewFetch();
  } catch {
    elements.urlInput.focus();
  }
});
elements.urlInput.addEventListener('blur', () => {
  const normalizedUrl = getInstagramReelUrlDetails(elements.urlInput.value)?.normalizedUrl;
  if (normalizedUrl) elements.urlInput.value = normalizedUrl;
});
elements.urlInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') {
    event.preventDefault();
    startDownload('video');
  }
});

hidePreview();
