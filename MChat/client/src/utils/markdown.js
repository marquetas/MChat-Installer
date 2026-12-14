import { escapeHtml } from './escape.js';

function safeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  try {
    const url = new URL(raw, window.location.origin);
    return ['http:', 'https:'].includes(url.protocol) ? url.toString() : '';
  } catch {
    return '';
  }
}

export function renderMarkdown(input = '') {
  let html = escapeHtml(String(input));
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>');
  html = html.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  html = html.replace(/(^|\s)(https?:\/\/[^\s<]+)/g, (_, a, url) => {
    const href = safeUrl(url);
    if (!href) return `${a}${escapeHtml(url)}`;
    return `${a}<a href="${escapeHtml(href)}" target="_blank" rel="noreferrer noopener">${escapeHtml(url)}</a>`;
  });
  html = html.replace(/\n/g, '<br>');
  return html;
}
