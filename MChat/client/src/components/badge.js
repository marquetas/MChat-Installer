function escapeHtml(value) {
  return String(value || '').replace(/[&<>"]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[s] || s));
}

export function renderBadge(label, variant = 'neutral', options = {}) {
  if (label === undefined || label === null || label === '') return '';
  const extraClass = options.className ? ` ${options.className}` : '';
  const title = options.title ? ` title="${escapeHtml(options.title)}"` : '';
  const ariaLabel = options.ariaLabel ? ` aria-label="${escapeHtml(options.ariaLabel)}"` : '';
  const icon = options.icon ? `<span class="app-badge-icon" aria-hidden="true">${options.icon}</span>` : '';
  return `<span class="app-badge app-badge-${variant}${extraClass}"${title}${ariaLabel}>${icon}<span class="app-badge-label">${escapeHtml(label)}</span></span>`;
}
