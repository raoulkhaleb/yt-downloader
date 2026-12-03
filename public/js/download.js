// Node rejects non-ASCII header values, so send an ASCII fallback plus RFC 5987 filename*.
export function contentDisposition(filename) {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
}

// Reads the filename from Content-Disposition (prefers the UTF-8 filename* form).
export function filenameFromDisposition(disposition, fallbackName) {
  const encoded = /filename\*=UTF-8''([^;\s]+)/i.exec(disposition || '');
  if (encoded) {
    try { return decodeURIComponent(encoded[1]); } catch { /* fall through */ }
  }
  const plain = /filename="?([^";\n]+)"?/i.exec(disposition || '');
  return plain?.[1] || fallbackName;
}

export async function readError(response) {
  try {
    const data = await response.json();
    if (data?.error) return data.error;
  } catch { /* non-JSON error body */ }
  return `Server error (${response.status}).`;
}

export async function saveDownload(response, fallbackName) {
  const filename = filenameFromDisposition(response.headers.get('content-disposition'), fallbackName);
  const blob = await response.blob();
  if (!blob.size) throw new Error('Download completed with an empty file. Please try again.');

  const blobUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = blobUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2_000);
  return filename;
}
