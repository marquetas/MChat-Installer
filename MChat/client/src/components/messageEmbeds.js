import { renderInviteCard } from './inviteCard.js';
import { escapeHtml } from '../utils/escape.js';
import { renderIcon } from '../utils/icons.js';

function safeUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.startsWith('/')) return raw;
  try {
    const url = new URL(raw, window.location.origin);
    if (!['http:', 'https:'].includes(url.protocol)) return '';
    return url.toString();
  } catch {
    return '';
  }
}

function formatBytes(bytes = 0) {
  const value = Number(bytes || 0);
  if (!value) return 'Archivo';
  const units = ['B', 'KB', 'MB', 'GB'];
  let idx = 0;
  let current = value;
  while (current >= 1024 && idx < units.length - 1) {
    current /= 1024;
    idx += 1;
  }
  return `${current >= 10 || idx === 0 ? Math.round(current) : current.toFixed(1)} ${units[idx]}`;
}

export function renderMessageEmbed(embed) {
  if (!embed || typeof embed !== 'object') return '';
  const type = String(embed.type || '');
  if (type === 'server_invite') return renderInviteCard(embed);
  if (type === 'link_preview') {
    const title = escapeHtml(embed.title || embed.url || 'Enlace');
    const description = escapeHtml(embed.description || '');
    const siteName = escapeHtml(embed.site_name || 'Web');
    const imageUrl = safeUrl(embed.image_url);
    const image = imageUrl ? `<div class="link-embed-image-wrap"><img class="link-embed-image" src="${escapeHtml(imageUrl)}" alt=""></div>` : '';
    const linkUrl = safeUrl(embed.url || '') || '#';
    return `
      <a class="link-embed" href="${escapeHtml(linkUrl)}" target="_blank" rel="noreferrer noopener">
        <div class="link-embed-body">
          <div class="link-embed-meta">${siteName}</div>
          <strong class="link-embed-title">${title}</strong>
          ${description ? `<span class="link-embed-description">${description}</span>` : ''}
        </div>
        ${image}
      </a>
    `;
  }
  if (type === 'file_attachment') {
    const fileName = escapeHtml(embed.file_name || embed.name || 'Archivo');
    const fileSize = formatBytes(embed.file_size || embed.size || 0);
    const mime = String(embed.mime_type || '').toLowerCase();
    const url = escapeHtml(safeUrl(embed.file_url || embed.url || '') || '#');
    if (/^image\//.test(mime)) {
      return `
        <figure class="message-image-attachment" aria-label="Imagen adjunta">
          <a class="message-image-attachment-link" href="${url}" data-media-viewer-src="${url}" data-media-viewer-title="${fileName}" draggable="false" ondragstart="return false">
            <img class="message-image-attachment-img" src="${url}" alt="${fileName}" loading="lazy" decoding="async" draggable="false">
            <figcaption class="message-image-attachment-overlay">
              <span class="message-image-attachment-title">${fileName}</span>
              <span class="message-image-attachment-info">${fileSize}</span>
            </figcaption>
          </a>
        </figure>
      `;
    }
    return `
      <div class="file-embed">
        <a class="file-embed-main" href="${url}" target="_blank" rel="noreferrer noopener">
          <div class="file-embed-icon" aria-hidden="true">${renderIcon('attachment', 'file-embed-icon-svg')}</div>
          <div class="file-embed-body">
            <strong>${fileName}</strong>
            <span>${fileSize}</span>
          </div>
        </a>
        <button type="button" class="file-embed-download" data-download-url="${url}" data-download-name="${fileName}" aria-label="Descargar ${fileName}" title="Descargar">${renderIcon('download', 'file-embed-download-icon')}</button>
      </div>
    `;
  }
  return '';
}
