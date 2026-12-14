import { escapeHtml } from '../utils/escape.js';
import { renderIcon } from '../utils/icons.js';

export function closeModal() {
  const root = document.getElementById('modal-root');
  if (root) root.innerHTML = '';
}

export function openModal({ title, content }) {
  const root = document.getElementById('modal-root');
  const rawContent = String(content || '');
  const modalClasses = ['modal-card'];
  if (rawContent.includes('settings-modal-shell')) modalClasses.push('is-settings-modal');
  if (rawContent.includes('media-viewer-modal')) modalClasses.push('is-media-viewer');
  root.innerHTML = `
    <div class="modal-backdrop">
      <div class="${modalClasses.join(' ')}">
        <div class="modal-head">
          <h3>${escapeHtml(title)}</h3>
          <button class="icon-btn" id="modal-close-btn" type="button" aria-label="Cerrar">${renderIcon('close')}</button>
        </div>
        <div class="modal-body">${rawContent}</div>
      </div>
    </div>
  `;
  const close = () => closeModal();
  root.querySelector('.modal-backdrop').addEventListener('click', ev => {
    if (ev.target.classList.contains('modal-backdrop')) close();
  });
  root.querySelector('#modal-close-btn')?.addEventListener('click', close);
  requestAnimationFrame(() => window.__MB_INIT_GIF_AVATARS?.(root));
}
