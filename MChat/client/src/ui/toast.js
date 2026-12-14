import { store } from '../store/index.js';

const recentToasts = new Map();
const TOAST_TTL_MS = 1800;
const MAX_TOASTS = 3;

function toastKey(message, type, payload = {}) {
  const messageId = String(payload?.messageId || payload?.id || '').trim();
  if (messageId) return `${type}:id:${messageId}`;
  return `${type}:${String(message || '').trim().toLowerCase()}`;
}

function renderToastContent(input) {
  const wrapper = document.createElement('div');
  wrapper.className = 'toast-content';
  const title = document.createElement('strong');
  title.className = 'toast-title';
  title.textContent = String((typeof input === 'object' && input ? (input.title || input.message || 'Aviso') : input) || '');
  wrapper.appendChild(title);
  const subtitleText = typeof input === 'object' && input ? (input.subtitle || input.body || '') : '';
  const subtitle = subtitleText ? document.createElement('span') : null;
  if (subtitle) {
    subtitle.className = 'toast-subtitle';
    subtitle.textContent = String(subtitleText);
    wrapper.appendChild(subtitle);
  }
  return wrapper;
}

export function pushToast(input, type = 'info', options = {}) {
  const root = document.getElementById('toast-root');
  if (!root) return;

  const userStatus = String(store.getState().user?.status || '').trim().toLowerCase();
  if (userStatus === 'busy' && !options.force) return;

  const payload = typeof input === 'object' && input ? input : { title: String(input || '') };
  if (options.replaceExisting) {
    root.replaceChildren();
  }
  const key = toastKey(typeof input === 'object' ? `${payload.title || payload.message || ''}:${payload.subtitle || payload.body || ''}` : input, type, payload);
  const now = Date.now();
  const lastSeen = recentToasts.get(key) || 0;
  if (now - lastSeen < TOAST_TTL_MS) return;
  recentToasts.set(key, now);

  const route = options.route || payload.route || null;
  const duration = Number(options.duration || payload.duration || 2600);

  const item = document.createElement('div');
  item.className = `toast toast-${type}${route ? ' toast-clickable' : ''}`;
  item.setAttribute('role', 'status');
  item.setAttribute('aria-live', 'polite');
  item.append(renderToastContent(payload));
  item.style.pointerEvents = 'auto';

  if (route) {
    item.addEventListener('click', () => {
      window.focus?.();
      window.dispatchEvent(new CustomEvent('marblockchat:navigate', { detail: route }));
    });
  }

  root.append(item);

  while (root.children.length > MAX_TOASTS) {
    root.firstElementChild?.remove();
  }

  requestAnimationFrame(() => item.classList.add('show'));
  setTimeout(() => {
    item.classList.remove('show');
    setTimeout(() => item.remove(), 220);
  }, Math.max(1200, duration));
}
