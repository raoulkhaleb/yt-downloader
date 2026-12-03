import test from 'node:test';
import assert from 'node:assert/strict';
import {
  INSTAGRAM_URL_ERROR,
  getInstagramReelUrlDetails,
  isValidInstagramVideoUrl,
  normalizeInstagramReelUrl,
} from '../public/js/instagram-url.js';
import {
  classifyInstagramYtdlpError,
  createInstagramService,
  mapInstagramInfo,
} from '../lib/instagram-downloader.js';

const silentLogger = {
  info() {},
  warn() {},
  log() {},
};

test('normalizes direct reel URLs across supported hosts', () => {
  assert.equal(
    normalizeInstagramReelUrl('https://m.instagram.com/reel/ABC123/?igsh=abc'),
    'https://www.instagram.com/reel/ABC123/',
  );
  assert.equal(
    normalizeInstagramReelUrl('https://www.instagram.com/share/reel/XYZ987/?foo=bar'),
    'https://www.instagram.com/share/reel/XYZ987/',
  );
});

test('rejects non-Instagram and unsupported Instagram URLs', () => {
  assert.equal(isValidInstagramVideoUrl('https://example.com/reel/ABC123/'), false);
  assert.equal(isValidInstagramVideoUrl('https://www.instagram.com/stories/test/123/'), false);
  assert.equal(normalizeInstagramReelUrl('not-a-url'), null);
});

test('keeps compatibility with post-like reel links during normalization', () => {
  assert.deepEqual(getInstagramReelUrlDetails('https://instagram.com/p/ABC123/'), {
    kind: 'postLike',
    shortcode: 'ABC123',
    normalizedUrl: 'https://www.instagram.com/p/ABC123/',
  });
});

test('accepts the reported /p/ reel URL format', () => {
  assert.equal(
    normalizeInstagramReelUrl('https://www.instagram.com/p/DYCdAyMqC35/'),
    'https://www.instagram.com/p/DYCdAyMqC35/',
  );
  assert.equal(
    isValidInstagramVideoUrl('https://www.instagram.com/p/DYCdAyMqC35/'),
    true,
  );
});

test('accepts mobile Instagram post and reel URLs', () => {
  assert.equal(
    normalizeInstagramReelUrl('https://m.instagram.com/p/DYCdAyMqC35/?utm_source=ig_web_copy_link'),
    'https://www.instagram.com/p/DYCdAyMqC35/',
  );
  assert.equal(
    normalizeInstagramReelUrl('https://m.instagram.com/reel/ABC123/?igsh=abc'),
    'https://www.instagram.com/reel/ABC123/',
  );
});

test('maps successful reel metadata into UI payload', () => {
  const details = getInstagramReelUrlDetails('https://www.instagram.com/reel/ABC123/');
  const mapped = mapInstagramInfo({
    id: 'ABC123',
    title: '  Test   Reel  ',
    description: '  Short caption for the reel.  ',
    thumbnail: 'https://cdn.example/thumb.jpg',
    duration: 19.6,
    uploader: '@creatorname',
    channel: 'Creator Display Name',
    is_video: true,
    webpage_url: 'https://www.instagram.com/reel/ABC123/',
  }, details);

  assert.equal(mapped.id, 'ABC123');
  assert.equal(mapped.title, 'Test Reel');
  assert.equal(mapped.thumbnail, 'https://cdn.example/thumb.jpg');
  assert.equal(mapped.canonicalUrl, 'https://www.instagram.com/reel/ABC123/');
  assert.equal(mapped.creatorUsername, 'creatorname');
  assert.equal(mapped.creatorName, 'Creator Display Name');
  assert.equal(mapped.caption, 'Short caption for the reel.');
  assert.equal(mapped.durationSeconds, 19.6);
});

test('accepts /p/ links when Instagram metadata shows a downloadable single video', () => {
  const details = getInstagramReelUrlDetails('https://www.instagram.com/p/DYCdAyMqC35/');
  const mapped = mapInstagramInfo({
    id: 'DYCdAyMqC35',
    display_id: 'DYCdAyMqC35',
    title: 'Video by 22francc',
    thumbnail: 'https://cdn.example/reel.jpg',
    duration: 25.925,
    extractor_key: 'Instagram',
    webpage_url: 'https://www.instagram.com/p/DYCdAyMqC35/',
    original_url: 'https://www.instagram.com/p/DYCdAyMqC35/',
    formats: [
      { format_id: 'audio-only', vcodec: 'none', acodec: 'mp4a.40.2' },
      { format_id: 'video-1080', vcodec: 'vp09.00.40.08', acodec: 'none' },
    ],
  }, details);

  assert.equal(mapped.id, 'DYCdAyMqC35');
  assert.equal(mapped.title, 'Video by 22francc');
  assert.equal(mapped.thumbnail, 'https://cdn.example/reel.jpg');
  assert.equal(mapped.canonicalUrl, 'https://www.instagram.com/p/DYCdAyMqC35/');
});

test('rejects post-like links that do not contain downloadable video metadata', async () => {
  const service = createInstagramService({
    logger: silentLogger,
    executeCommand: async () => ({
      code: 0,
      stdout: JSON.stringify({
        id: 'ABC123',
        extractor_key: 'Instagram',
        webpage_url: 'https://www.instagram.com/p/ABC123/',
        formats: [
          { format_id: 'image', vcodec: 'none', acodec: 'none' },
        ],
      }),
      stderr: '',
    }),
  });

  const result = await service.fetchInfo('https://www.instagram.com/p/ABC123/');
  assert.equal(result.ok, false);
  assert.equal(result.status, 422);
  assert.equal(result.error, 'This reel has no downloadable video.');
});

test('returns extractor metadata for successful reel info requests', async () => {
  let executeCount = 0;
  const service = createInstagramService({
    logger: silentLogger,
    executeCommand: async ({ args }) => {
      executeCount += 1;
      assert.ok(args.includes('--dump-single-json'));
      return {
        code: 0,
        stdout: JSON.stringify({
          id: 'ABC123',
          title: 'Public Reel',
          description: 'A compact preview caption',
          thumbnail: 'https://cdn.example/thumb.jpg',
          duration: 42.2,
          uploader: '@previewuser',
          channel: 'Preview Creator',
          is_video: true,
          webpage_url: 'https://www.instagram.com/reel/ABC123/',
        }),
        stderr: '',
      };
    },
  });

  const first = await service.fetchInfo('https://www.instagram.com/reel/ABC123/');
  const second = await service.fetchInfo('https://www.instagram.com/reel/ABC123/');

  assert.equal(first.ok, true);
  assert.equal(first.data.title, 'Public Reel');
  assert.equal(first.data.hasAudio, false);
  assert.equal(first.data.creatorUsername, 'previewuser');
  assert.equal(first.data.creatorName, 'Preview Creator');
  assert.equal(first.data.caption, 'A compact preview caption');
  assert.equal(first.data.durationSeconds, 42.2);
  assert.equal(second.ok, true);
  assert.equal(executeCount, 1);
});

test('prefers stable creator metadata when instagram returns numeric ids', () => {
  const details = getInstagramReelUrlDetails('https://www.instagram.com/p/NUMERIC123/');
  const mapped = mapInstagramInfo({
    id: 'NUMERIC123',
    title: 'Video by creator_name',
    uploader: '1234567890',
    uploader_id: '1234567890',
    channel: '@creator_name',
    channel_id: '1234567890',
    description: 'Caption text',
    duration: 11,
    extractor_key: 'Instagram',
    webpage_url: 'https://www.instagram.com/p/NUMERIC123/',
    formats: [
      { format_id: 'audio-only', vcodec: 'none', acodec: 'mp4a.40.2' },
      { format_id: 'video-only', vcodec: 'avc1.4d401f', acodec: 'none' },
    ],
  }, details);

  assert.equal(mapped.creatorUsername, 'creator_name');
  assert.equal(mapped.creatorName, '');
  assert.equal(mapped.caption, 'Caption text');
});

test('returns graceful errors for private, deleted, and invalid reels', async () => {
  const service = createInstagramService({
    logger: silentLogger,
    executeCommand: async ({ normalizedUrl }) => {
      if (normalizedUrl.endsWith('/PRIVATE123/')) {
        return { code: 1, stdout: '', stderr: 'ERROR: Login required. Use --cookies-from-browser.' };
      }
      if (normalizedUrl.endsWith('/DELETED123/')) {
        return { code: 1, stdout: '', stderr: 'ERROR: HTTP Error 404: Not Found' };
      }
      return { code: 1, stdout: '', stderr: 'ERROR: Unsupported URL' };
    },
  });

  const privateResult = await service.fetchInfo('https://www.instagram.com/reel/PRIVATE123/');
  assert.equal(privateResult.ok, false);
  assert.equal(privateResult.status, 403);
  assert.equal(privateResult.error, 'This reel is private or requires Instagram login/cookies.');

  const deletedResult = await service.fetchInfo('https://www.instagram.com/reel/DELETED123/');
  assert.equal(deletedResult.ok, false);
  assert.equal(deletedResult.status, 404);
  assert.match(deletedResult.error, /expired|deleted/i);

  const invalidResult = await service.fetchInfo('https://www.instagram.com/reel/BAD123/');
  assert.equal(invalidResult.ok, false);
  assert.equal(invalidResult.status, 400);
  assert.equal(invalidResult.error, INSTAGRAM_URL_ERROR);
});

test('classifies common API failure modes', () => {
  assert.equal(
    classifyInstagramYtdlpError('ERROR: No video formats found!'),
    'This reel has no downloadable video.',
  );
  assert.equal(
    classifyInstagramYtdlpError('ERROR: HTTP Error 429: Too Many Requests'),
    'Instagram is rate-limiting requests. Please wait a minute and try again.',
  );
  assert.equal(
    classifyInstagramYtdlpError('ERROR: timed out while downloading'),
    'Network error reaching Instagram. Please try again.',
  );
});

test('retries transient failures during download and returns the produced file', async () => {
  let downloadAttempt = 0;
  const service = createInstagramService({
    logger: silentLogger,
    executeCommand: async ({ mode }) => {
      if (mode === 'info') {
        return {
          code: 0,
          stdout: JSON.stringify({
            id: 'ABC123',
            title: 'Final Reel',
            extractor_key: 'Instagram',
            webpage_url: 'https://www.instagram.com/reel/ABC123/',
            formats: [
              { format_id: 'audio-only', vcodec: 'none', acodec: 'mp4a.40.2' },
              { format_id: 'video-only', vcodec: 'vp09.00.30.08', acodec: 'none' },
            ],
          }),
          stderr: '',
        };
      }

      downloadAttempt += 1;
      if (mode === 'download' && downloadAttempt < 2) {
        return { code: 1, stdout: '', stderr: 'ERROR: HTTP Error 429: Too Many Requests' };
      }
      return {
        code: 0,
        stdout: '__TITLE__Final Reel\n__PATH__C:\\temp\\reel.mp4',
        stderr: '',
      };
    },
  });

  const result = await service.downloadVideo(
    'https://www.instagram.com/reel/ABC123/',
    'C:\\temp',
  );

  assert.equal(result.ok, true);
  assert.equal(result.data.title, 'Final Reel');
  assert.equal(result.data.path, 'C:\\temp\\reel.mp4');
  assert.equal(downloadAttempt, 2);
});

test('downloads instagram reel audio as mp3 when audio is available', async () => {
  let attempt = 0;
  const service = createInstagramService({
    logger: silentLogger,
    executeCommand: async ({ mode }) => {
      attempt += 1;
      if (mode === 'info') {
        return {
          code: 0,
          stdout: JSON.stringify({
            id: 'AUDIO123',
            title: 'Audio Reel',
            extractor_key: 'Instagram',
            webpage_url: 'https://www.instagram.com/p/AUDIO123/',
            formats: [
              { format_id: 'audio-only', vcodec: 'none', acodec: 'mp4a.40.2', audio_ext: 'm4a' },
              { format_id: 'video', vcodec: 'avc1.4d401f', acodec: 'none' },
            ],
          }),
          stderr: '',
        };
      }

      return {
        code: 0,
        stdout: '__TITLE__Audio Reel\n__PATH__C:\\temp\\audio-reel.mp3',
        stderr: '',
      };
    },
  });

  const result = await service.downloadAudio(
    'https://www.instagram.com/p/AUDIO123/',
    'C:\\temp',
  );

  assert.equal(result.ok, true);
  assert.equal(result.data.title, 'Audio Reel');
  assert.equal(result.data.extension, 'mp3');
  assert.equal(result.data.path, 'C:\\temp\\audio-reel.mp3');
  assert.equal(attempt, 2);
});

test('rejects instagram audio download when reel has no audio track', async () => {
  const service = createInstagramService({
    logger: silentLogger,
    executeCommand: async ({ mode }) => {
      assert.equal(mode, 'info');
      return {
        code: 0,
        stdout: JSON.stringify({
          id: 'MUTE123',
          title: 'Muted Reel',
          extractor_key: 'Instagram',
          webpage_url: 'https://www.instagram.com/p/MUTE123/',
          formats: [
            { format_id: 'video', vcodec: 'avc1.4d401f', acodec: 'none', audio_ext: 'none' },
          ],
        }),
        stderr: '',
      };
    },
  });

  const result = await service.downloadAudio(
    'https://www.instagram.com/p/MUTE123/',
    'C:\\temp',
  );

  assert.equal(result.ok, false);
  assert.equal(result.status, 422);
  assert.equal(result.error, 'This reel has no audio track available.');
});

test('falls back to native instagram audio when mp3 conversion fails', async () => {
  let audioAttempt = 0;
  const service = createInstagramService({
    logger: silentLogger,
    executeCommand: async ({ mode }) => {
      if (mode === 'info') {
        return {
          code: 0,
          stdout: JSON.stringify({
            id: 'FALLBACK123',
            title: 'Fallback Reel',
            extractor_key: 'Instagram',
            webpage_url: 'https://www.instagram.com/p/FALLBACK123/',
            formats: [
              { format_id: 'audio-only', vcodec: 'none', acodec: 'mp4a.40.2', audio_ext: 'm4a' },
              { format_id: 'video', vcodec: 'avc1.4d401f', acodec: 'none' },
            ],
          }),
          stderr: '',
        };
      }

      if (mode === 'audio') {
        audioAttempt += 1;
        return {
          code: 1,
          stdout: '',
          stderr: 'ERROR: Postprocessing: ffmpeg not found',
        };
      }

      assert.equal(mode, 'audio_fallback');
      return {
        code: 0,
        stdout: '__TITLE__Fallback Reel\n__PATH__C:\\temp\\fallback-reel.m4a',
        stderr: '',
      };
    },
  });

  const result = await service.downloadAudio(
    'https://www.instagram.com/p/FALLBACK123/',
    'C:\\temp',
  );

  assert.equal(result.ok, true);
  assert.equal(result.data.extension, 'm4a');
  assert.equal(result.data.path, 'C:\\temp\\fallback-reel.m4a');
  assert.equal(audioAttempt, 1);
});
