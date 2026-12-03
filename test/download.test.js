import test from 'node:test';
import assert from 'node:assert/strict';
import { contentDisposition, filenameFromDisposition } from '../public/js/download.js';

test('content-disposition round-trips non-ASCII filenames and stays a valid header', () => {
  for (const name of ['日本語_🎵.mp4', "Rock_'n'_Roll_(Live)*.mp3", 'plain.mp4']) {
    const header = contentDisposition(name);
    assert.match(header, /^[\x20-\x7e]+$/);
    assert.equal(filenameFromDisposition(header, 'x'), name);
  }
  assert.equal(filenameFromDisposition('attachment; filename="a.mp4"', 'x'), 'a.mp4');
  assert.equal(filenameFromDisposition('', 'fallback.mp4'), 'fallback.mp4');
});
