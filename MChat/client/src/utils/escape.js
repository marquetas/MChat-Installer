const ESCAPE_MAP = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
};

export function escapeHtml(input = '') {
  return String(input).replace(/[&<>"']/g, ch => ESCAPE_MAP[ch]);
}
