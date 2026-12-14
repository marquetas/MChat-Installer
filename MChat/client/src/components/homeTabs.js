import { renderBadge } from './badge.js';
export function renderHomeTabs(counts = {}) {
  const pending = (counts.received || 0) + (counts.sent || 0);
  const badge = pending ? ` ${renderBadge(pending, 'neutral', { className: 'tab-count' })}` : '';
  return `
    <div class="home-tabs home-tabs-centered home-tabs-single" role="navigation" aria-label="Accesos de amigos">
      <button type="button" class="tab-btn friends-cta" data-action="open-friends-page" aria-label="Abrir amigos">Amigos${badge}</button>
    </div>
  `;
}
