import dns from 'node:dns/promises';
import net from 'node:net';
import { toShortText, sanitizePublicUrl } from '../utils/sanitize.js';

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127(?:\.\d{1,3}){3}$/,
  /^10(?:\.\d{1,3}){3}$/,
  /^192\.168(?:\.\d{1,3}){2}$/,
  /^172\.(1[6-9]|2\d|3[0-1])(?:\.\d{1,3}){2}$/,
  /^169\.254(?:\.\d{1,3}){2}$/,
  /^100\.(6[4-9]|[7-9]\d)(?:\.\d{1,3}){2}$/,
  /^::1$/,
  /^fc00:/i,
  /^fe80:/i,
  /^::ffff:127\./i
];

const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_REDIRECTS = 3;

function isPrivateHost(hostname = '') {
  return PRIVATE_HOST_PATTERNS.some(rx => rx.test(String(hostname || '').trim()));
}

function isPrivateIp(address = '') {
  const ip = String(address || '').trim();
  if (!ip) return true;
  if (isPrivateHost(ip)) return true;
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(n => Number(n));
    if (parts.length !== 4 || parts.some(n => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 10) return true;
    if (a === 127) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80') || lower.startsWith('::ffff:127.');
  }
  return true;
}

async function isPublicHostname(hostname = '') {
  if (!hostname) return false;
  if (isPrivateHost(hostname)) return false;
  try {
    const lookups = await dns.lookup(hostname, { all: true, verbatim: true });
    if (!lookups.length) return false;
    return lookups.every(entry => !isPrivateIp(entry.address));
  } catch {
    return false;
  }
}

async function resolveSafeUrl(input) {
  let current;
  try {
    current = new URL(input);
  } catch {
    return null;
  }

  for (let i = 0; i < MAX_REDIRECTS; i += 1) {
    if (!['http:', 'https:'].includes(current.protocol)) return null;
    if (!await isPublicHostname(current.hostname)) return null;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    let response;
    try {
      response = await fetch(current.toString(), {
        method: 'GET',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'user-agent': 'MarblockChat/1.0'
        }
      });
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return null;
      try {
        current = new URL(location, current);
        continue;
      } catch {
        return null;
      }
    }

    return { response, finalUrl: current };
  }

  return null;
}

async function readLimitedText(response) {
  const contentLength = Number(response.headers.get('content-length') || 0);
  if (Number.isFinite(contentLength) && contentLength > MAX_PREVIEW_BYTES) {
    throw new Error('Response too large');
  }

  if (!response.body?.getReader) {
    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_PREVIEW_BYTES) throw new Error('Response too large');
    return text;
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let total = 0;
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > MAX_PREVIEW_BYTES) throw new Error('Response too large');
      text += decoder.decode(value, { stream: true });
    }
    text += decoder.decode();
    return text;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

export function extractFirstHttpUrl(text = '') {
  const match = String(text || '').match(/(^|\s)(https?:\/\/[^\s<]+)/i);
  if (!match) return null;
  return match[2] || null;
}

function pickMeta(html, names = []) {
  for (const name of names) {
    const patterns = [
      new RegExp(`<meta[^>]+property=["']${name}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${name}["'][^>]*>`, 'i'),
      new RegExp(`<meta[^>]+name=["']${name}["'][^>]+content=["']([^"']+)["'][^>]*>`, 'i'),
      new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${name}["'][^>]*>`, 'i')
    ];
    for (const pattern of patterns) {
      const m = html.match(pattern);
      if (m?.[1]) return m[1].trim();
    }
  }
  return '';
}

function stripHtml(input = '') {
  return String(input || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function buildLinkPreviewEmbed(content = '') {
  const rawUrl = extractFirstHttpUrl(content);
  if (!rawUrl) return null;

  const work = (async () => {
    let resolved;
    try {
      resolved = await resolveSafeUrl(rawUrl);
    } catch {
      return null;
    }
    if (!resolved) return null;

    const { response, finalUrl } = resolved;
    const contentType = String(response.headers.get('content-type') || '').toLowerCase();
    if (!response.ok || !contentType.includes('text/html')) return null;

    let html;
    try {
      html = await readLimitedText(response);
    } catch {
      return null;
    }

    const title = toShortText(
      pickMeta(html, ['og:title', 'twitter:title']) ||
      (html.match(/<title[^>]*>([^<]+)<\/title>/i)?.[1] || ''),
      90
    );
    const description = toShortText(
      pickMeta(html, ['og:description', 'twitter:description', 'description']) ||
      stripHtml(html).replace(title, '').trim(),
      160
    );
    const imageUrl = sanitizePublicUrl(pickMeta(html, ['og:image', 'twitter:image']) || '') || '';
    const siteName = toShortText(pickMeta(html, ['og:site_name']) || finalUrl.hostname.replace(/^www\./i, ''), 40);

    return {
      type: 'link_preview',
      url: finalUrl.toString(),
      title: title || finalUrl.hostname,
      description,
      image_url: imageUrl,
      site_name: siteName
    };
  })();

  let timer = null;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(null), 3000);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
