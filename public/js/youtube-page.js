import { readError, saveDownload } from './download.js';

const $ = (id) => document.getElementById(id);
const urlInput = $('urlInput');

function isValidYouTubeUrl(url) {
  try {
    return ['youtube.com', 'www.youtube.com', 'youtu.be', 'm.youtube.com'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function extractVideoId(url) {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'youtu.be') return parsed.pathname.split('/')[1] || null;
    const [, kind, id] = parsed.pathname.split('/');
    if (['shorts', 'live', 'embed'].includes(kind)) return id || null;
    return parsed.searchParams.get('v');
  } catch {
    return null;
  }
}

function showMessage(kind, text) {
  $('errorBox').classList.toggle('visible', kind === 'error');
  $('successBox').classList.toggle('visible', kind === 'success');
  if (kind) $(`${kind}Box`).textContent = text;
}

function setLoading(isLoading, type) {
  $('btnVideo').disabled = isLoading;
  $('btnAudio').disabled = isLoading;
  $('progressArea').classList.toggle('hidden', !isLoading);
  if (isLoading) {
    $('statusText').textContent = type === 'video'
      ? 'Downloading video — this may take a while…'
      : 'Downloading and converting to MP3…';
  }
}

let downloading = false;

async function startDownload(type) {
  if (downloading) return;
  const url = urlInput.value.trim();
  const quality = $('qualitySelect').value;
  showMessage(null);

  if (!url) return showMessage('error', 'Please paste a YouTube URL.');
  if (!isValidYouTubeUrl(url)) {
    return showMessage('error', "That doesn't look like a valid YouTube URL. Try youtube.com or youtu.be links.");
  }

  downloading = true;
  setLoading(true, type);
  try {
    const response = await fetch(type === 'video' ? '/api/download/video' : '/api/download/audio', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(type === 'video' ? { url, quality } : { url }),
    });
    if (!response.ok) throw new Error(await readError(response));
    const filename = await saveDownload(response, type === 'video' ? 'video.mp4' : 'audio.mp3');
    showMessage('success', `Done! Saved "${filename}"`);
  } catch (err) {
    showMessage('error', err.message || 'An unexpected error occurred. Check the server logs.');
  } finally {
    downloading = false;
    setLoading(false, type);
  }
}

let infoController = null;
let debounceTimer = null;

function onUrlInput() {
  const url = urlInput.value.trim();
  clearTimeout(debounceTimer);
  infoController?.abort();

  const videoId = isValidYouTubeUrl(url) ? extractVideoId(url) : null;
  if (!videoId) {
    $('preview').classList.remove('visible');
    return;
  }

  const thumb = $('previewThumb');
  const titleEl = $('previewTitle');
  thumb.onerror = () => { thumb.onerror = null; thumb.src = `https://img.youtube.com/vi/${videoId}/hqdefault.jpg`; };
  thumb.src = `https://img.youtube.com/vi/${videoId}/mqdefault.jpg`;
  titleEl.textContent = 'Fetching title…';
  titleEl.classList.add('loading');
  $('preview').classList.add('visible');

  debounceTimer = setTimeout(async () => {
    infoController = new AbortController();
    try {
      const res = await fetch(`/api/info?url=${encodeURIComponent(url)}`, { signal: infoController.signal });
      const data = await res.json();
      titleEl.textContent = data.title || data.error || 'Could not fetch title.';
      titleEl.classList.toggle('loading', !data.title);
    } catch (err) {
      if (err.name !== 'AbortError') titleEl.textContent = 'Could not fetch title.';
    }
  }, 500);
}

$('btnVideo').addEventListener('click', () => startDownload('video'));
$('btnAudio').addEventListener('click', () => startDownload('audio'));
$('btnPaste').addEventListener('click', async () => {
  try {
    urlInput.value = (await navigator.clipboard.readText()).trim();
    onUrlInput();
  } catch {
    urlInput.focus();
  }
});
urlInput.addEventListener('input', onUrlInput);
urlInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') startDownload('video');
});
