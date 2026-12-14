import { escapeHtml } from '../utils/escape.js';

export function renderInviteCard(embed) {
  const title = escapeHtml(embed.title || 'Invitación a servidor');
  const name = escapeHtml(embed.server_name || 'Servidor');
  const description = escapeHtml(embed.server_description || '');
  const memberCount = Number(embed.member_count || 0);

  return `
    <div class="invite-card" data-invite-code="${escapeHtml(embed.code || "")}" role="group" aria-label="${title}">
      <div class="invite-card-top">
        <div class="invite-title">${title}</div>
      </div>
      <div class="invite-name">${name}</div>
      ${description ? `<div class="invite-description">${description}</div>` : ''}
      <div class="invite-meta">${memberCount} miembros</div>
      <button type="button" class="invite-join-btn" data-join-invite="${escapeHtml(embed.code || "")}">Unirse</button>
    </div>
  `;
}
