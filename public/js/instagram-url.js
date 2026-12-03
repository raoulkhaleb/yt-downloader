const INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
]);

const DIRECT_REEL_RE = /^\/reel\/([^/?#]+)\/?$/i;
const SHARE_REEL_RE = /^\/share\/reel\/([^/?#]+)\/?$/i;
const POST_RE = /^\/p\/([^/?#]+)\/?$/i;

export const INSTAGRAM_URL_ERROR =
  'Use a public Instagram Reel link, e.g. instagram.com/reel/<id>/, instagram.com/p/<id>/, or instagram.com/share/reel/<id>/.';

export function getInstagramReelUrlDetails(rawUrl) {
  try {
    const parsed = new URL((rawUrl || '').trim());
    const hostname = parsed.hostname.toLowerCase();
    if (!INSTAGRAM_HOSTS.has(hostname)) return null;

    const pathname = parsed.pathname.replace(/\/+$/, '') || '/';
    const directMatch = pathname.match(DIRECT_REEL_RE);
    if (directMatch) {
      const shortcode = directMatch[1];
      return {
        kind: 'directReel',
        shortcode,
        normalizedUrl: `https://www.instagram.com/reel/${shortcode}/`,
      };
    }

    const shareMatch = pathname.match(SHARE_REEL_RE);
    if (shareMatch) {
      const shareCode = shareMatch[1];
      return {
        kind: 'shareReel',
        shortcode: shareCode,
        normalizedUrl: `https://www.instagram.com/share/reel/${shareCode}/`,
      };
    }

    const postMatch = pathname.match(POST_RE);
    if (postMatch) {
      const shortcode = postMatch[1];
      return {
        kind: 'postLike',
        shortcode,
        normalizedUrl: `https://www.instagram.com/p/${shortcode}/`,
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function normalizeInstagramReelUrl(rawUrl) {
  return getInstagramReelUrlDetails(rawUrl)?.normalizedUrl || null;
}

export function isValidInstagramVideoUrl(rawUrl) {
  return Boolean(getInstagramReelUrlDetails(rawUrl));
}
