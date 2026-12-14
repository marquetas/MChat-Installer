import { store } from '../store/index.js';
import { api } from '../services/api.js';
import { openModal, closeModal } from '../ui/modal.js';
import { pushToast } from '../ui/toast.js';
import { escapeHtml } from '../utils/escape.js';
import { safeMediaUrl } from '../utils/media.js';

function currentUserCanEditServer(server) {
  const state = store.getState();
  const currentUserId = String(state.user?.id || '');
  const member = (server?.members || []).find(m => String(m.id || '') === currentUserId);
  const role = String(member?.role_name || '').toLowerCase();
  return String(server?.owner_id || '') === currentUserId || role === 'admin' || role === 'ayudante';
}

function normalizeServerRecord(serverLike, fallback = null) {
  if (!serverLike && !fallback) return null;
  const base = serverLike || fallback;
  return {
    ...base,
    channels: serverLike?.channels || fallback?.channels || [],
    members: serverLike?.members || fallback?.members || []
  };
}

function renderSettingsSkeleton() {
  return `
    <div class="settings-modal-shell server-settings-shell server-settings-loading" aria-busy="true">
      <nav class="settings-modal-nav server-settings-nav" aria-hidden="true">
        <div class="skeleton skeleton-line skeleton-line-md"></div>
        <div class="skeleton skeleton-line skeleton-line-md"></div>
      </nav>
      <div class="settings-modal-panel server-settings-loading-panel">
        <div class="server-settings-loading-hero">
          <div class="skeleton skeleton-circle server-settings-loading-avatar"></div>
          <div class="server-settings-loading-copy">
            <div class="skeleton skeleton-line skeleton-line-lg"></div>
            <div class="skeleton skeleton-line skeleton-line-md"></div>
          </div>
        </div>
        <div class="skeleton skeleton-line skeleton-line-lg"></div>
        <div class="skeleton skeleton-line skeleton-line-md"></div>
        <div class="skeleton skeleton-line skeleton-line-md"></div>
        <div class="skeleton skeleton-line skeleton-line-sm"></div>
        <div class="skeleton skeleton-line skeleton-line-lg"></div>
      </div>
    </div>
  `;
}

export async function openServerSettingsModal(serverIdOverride = null) {
  const state = store.getState();
  const serverId = serverIdOverride || state.route.serverId;
  const baseServer = state.servers.find(s => s.id === serverId);
  if (!baseServer) return;

  let activeTab = 'general';
  let draftServer = normalizeServerRecord(baseServer);
  let canEdit = currentUserCanEditServer(draftServer);

  const refreshServerState = responseServer => {
    const updated = normalizeServerRecord(responseServer, draftServer);
    if (!updated) return;
    draftServer = updated;
    canEdit = currentUserCanEditServer(draftServer);
    const servers = (store.getState().servers || []).map(s => s.id === draftServer.id ? updated : s);
    store.setState({ servers });
    window.__MB_RENDER_CHROME?.();
  };

  const renderGeneralTab = () => `
    <form class="modal-form settings-form settings-section server-settings-form" id="server-settings-form">
      <div class="server-settings-hero">
        <div class="server-settings-icon-shell" aria-hidden="true">
          ${(safeMediaUrl(draftServer.icon_url, { allowBlob: true })) ? `<img class="server-settings-icon-image" src="${escapeHtml(safeMediaUrl(draftServer.icon_url, { allowBlob: true }))}" alt="">` : `<span>${(draftServer.name || 'S').slice(0, 1).toUpperCase()}</span>`}
        </div>
        <div class="server-settings-hero-copy">
          <strong>${escapeHtml(draftServer.name || 'Servidor')}</strong>
          <span class="muted">${(draftServer.description || '').trim() || 'Sin descripción'}</span>
          <span class="server-settings-hero-badge">${Number(draftServer.is_public) === 1 ? 'Servidor público' : 'Servidor privado'}</span>
        </div>
      </div>

      <label class="field"><span>Nombre del servidor</span><input name="name" value="${escapeHtml(draftServer.name || '')}" ${canEdit ? '' : 'disabled'} required /></label>
      <label class="field"><span>Descripción</span><textarea name="description" rows="3" ${canEdit ? '' : 'disabled'}>${escapeHtml(draftServer.description || '')}</textarea></label>
      <label class="toggle-row toggle-row-server"><span>Servidor público</span><input class="toggle-switch" type="checkbox" name="is_public" ${Number(draftServer.is_public) === 1 ? 'checked' : ''} ${canEdit ? '' : 'disabled'} /></label>
      <div class="modal-foot-actions settings-foot-actions">
        <div class="modal-foot-left"><button type="button" class="modal-secondary danger settings-logout-btn" id="server-settings-close-btn">Cerrar</button></div>
        <div class="modal-foot-right">
          <button type="button" class="ghost-btn" id="server-settings-channels-btn">Canales</button>
          <button type="submit" class="modal-primary" ${canEdit ? '' : 'disabled'}>Guardar cambios</button>
        </div>
      </div>
      <div class="auth-error" id="server-settings-error" aria-live="polite"></div>
    </form>
  `;

  const openCreateChannelSettingsModal = (defaultType = 'text') => {
    openModal({
      title: 'Crear canal',
      content: `
        <form class="modal-form create-channel-form" id="server-settings-create-channel-form">
          <label class="field"><span>Nombre del canal</span><input name="name" placeholder="general" required /></label>
          <label class="field"><span>Tipo</span>
            <select name="type">
              <option value="text" ${defaultType === 'text' ? 'selected' : ''}>Texto</option>
              <option value="voice" ${defaultType === 'voice' ? 'selected' : ''}>Voz</option>
            </select>
          </label>
          <div class="modal-foot-right">
            <button type="button" class="modal-secondary" id="cancel-server-settings-create-channel">Cancelar</button>
            <button type="submit" class="modal-primary">Crear</button>
          </div>
          <div class="auth-error" id="server-settings-create-channel-error" aria-live="polite"></div>
        </form>
      `
    });
    const form = document.getElementById('server-settings-create-channel-form');
    const error = document.getElementById('server-settings-create-channel-error');
    const cancelBtn = document.getElementById('cancel-server-settings-create-channel');
    cancelBtn?.addEventListener('click', closeModal);
    form.onsubmit = async ev => {
      ev.preventDefault();
      if (error) error.textContent = '';
      const data = Object.fromEntries(new FormData(form).entries());
      const submit = form.querySelector('button[type="submit"]');
      const originalText = submit?.textContent || 'Crear';
      if (submit) { submit.disabled = true; submit.textContent = 'Creando…'; }
      try {
        const response = await api.createChannel(draftServer.id, data);
        refreshServerState({ ...(response.server || draftServer), channels: response.channels || [], members: response.members || draftServer.members || [] });
        closeModal();
        pushToast('Canal creado', 'success');
        activeTab = 'channels';
        renderActiveTab();
      } catch (err) {
        if (error) error.textContent = err.message;
      } finally {
        if (submit) { submit.disabled = false; submit.textContent = originalText; }
      }
    };
  };

  const renderChannelsTab = () => {
    const channels = draftServer.channels || [];
    return `
      <section class="settings-section server-channels-section">
        <div class="server-settings-toolbar">
          <div class="settings-note">Crea, edita o elimina los canales del servidor.</div>
          <button type="button" class="modal-primary" id="server-settings-new-channel-btn" ${canEdit ? '' : 'disabled'}>Nuevo canal</button>
        </div>
        <div class="server-settings-list">
          ${channels.length ? channels.map(channel => `
            <div class="server-settings-channel-row">
              <div class="server-settings-channel-info">
                <strong>${channel.type === 'voice' ? '🔊' : '#'} ${escapeHtml(channel.name)}</strong>
                <span class="server-settings-channel-pill">${channel.type === 'voice' ? 'Voz' : 'Texto'}</span>
              </div>
              <div class="server-settings-channel-actions">
                <button type="button" class="ghost-btn" data-server-channel-edit="${escapeHtml(channel.id)}" ${canEdit ? '' : 'disabled'}>Editar</button>
                <button type="button" class="ghost-btn danger" data-server-channel-delete="${escapeHtml(channel.id)}" ${canEdit ? '' : 'disabled'}>Borrar</button>
              </div>
            </div>
          `).join('') : '<div class="empty-state server-settings-empty"><strong>No hay canales todavía.</strong><span class="muted">Crea el primero desde este panel.</span></div>'}
        </div>
        <div class="modal-foot-right">
          <button type="button" class="modal-primary" id="server-settings-back-btn">Volver</button>
        </div>
      </section>
    `;
  };

  const openEditChannelModal = channel => {
    openModal({
      title: 'Editar canal',
      content: `
        <form class="modal-form" id="edit-server-channel-form">
          <label class="field"><span>Nombre del canal</span><input name="name" value="${escapeHtml(channel.name || '')}" required /></label>
          <div class="modal-foot-right">
            <button type="button" class="modal-secondary" id="cancel-edit-channel">Cancelar</button>
            <button type="submit" class="modal-primary">Guardar</button>
          </div>
          <div class="auth-error" id="edit-channel-error" aria-live="polite"></div>
        </form>
      `
    });
    const editForm = document.getElementById('edit-server-channel-form');
    const cancelBtn = document.getElementById('cancel-edit-channel');
    const editError = document.getElementById('edit-channel-error');
    cancelBtn?.addEventListener('click', closeModal);
    editForm.onsubmit = async ev => {
      ev.preventDefault();
      if (editError) editError.textContent = '';
      const data = Object.fromEntries(new FormData(editForm).entries());
      const submit = editForm.querySelector('button[type="submit"]');
      const originalText = submit?.textContent || 'Guardar';
      if (submit) { submit.disabled = true; submit.textContent = 'Guardando…'; }
      try {
        const response = await api.updateChannel(draftServer.id, channel.id, data);
        refreshServerState({ ...draftServer, channels: response.channels || [], members: response.members || draftServer.members || [] });
        closeModal();
        pushToast('Canal actualizado', 'success');
      } catch (err) {
        if (editError) editError.textContent = err.message;
      } finally {
        if (submit) { submit.disabled = false; submit.textContent = originalText; }
      }
    };
  };

  const bindGeneral = () => {
    const form = document.getElementById('server-settings-form');
    const error = document.getElementById('server-settings-error');
    const closeBtn = document.getElementById('server-settings-close-btn');
    const channelsBtn = document.getElementById('server-settings-channels-btn');

    closeBtn?.addEventListener('click', closeModal);
    channelsBtn?.addEventListener('click', () => {
      activeTab = 'channels';
      renderActiveTab();
    });

    if (!form) return;

    form.onsubmit = async ev => {
      ev.preventDefault();
      if (error) error.textContent = '';
      const raw = Object.fromEntries(new FormData(form).entries());
      const submit = form.querySelector('button[type="submit"]');
      const originalText = submit?.textContent || 'Guardar cambios';
      if (submit) { submit.disabled = true; submit.textContent = 'Guardando…'; }
      try {
        const response = await api.updateServer(draftServer.id, {
          name: raw.name,
          description: raw.description || '',
          is_public: Boolean(raw.is_public)
        });
        refreshServerState({ ...response.server, channels: response.channels || [], members: response.members || [] });
        closeModal();
        pushToast('Servidor actualizado', 'success');
      } catch (err) {
        if (error) error.textContent = err.message;
      } finally {
        if (submit) { submit.disabled = false; submit.textContent = originalText; }
      }
    };
  };

  const bindChannels = () => {
    const backBtn = document.getElementById('server-settings-back-btn');
    const createBtn = document.getElementById('server-settings-new-channel-btn');

    backBtn?.addEventListener('click', () => {
      activeTab = 'general';
      renderActiveTab();
    });

    createBtn?.addEventListener('click', () => openCreateChannelSettingsModal('text'));

    document.querySelectorAll('[data-server-channel-edit]').forEach(btn => btn.addEventListener('click', () => {
      const channelId = btn.dataset.serverChannelEdit;
      const channel = (draftServer.channels || []).find(ch => ch.id === channelId);
      if (channel) openEditChannelModal(channel);
    }));

    document.querySelectorAll('[data-server-channel-delete]').forEach(btn => btn.addEventListener('click', () => {
      const channelId = btn.dataset.serverChannelDelete;
      const channel = (draftServer.channels || []).find(ch => ch.id === channelId);
      if (!channel) return;
      openModal({
        title: 'Eliminar canal',
        content: `
          <div class="modal-form">
            <p class="modal-copy">Vas a borrar <strong>${channel.type === 'voice' ? '🔊 ' : '# '}${escapeHtml(channel.name)}</strong>. Esta acción no se puede deshacer.</p>
            <div class="modal-foot-right">
              <button type="button" class="modal-secondary" id="cancel-delete-channel">Cancelar</button>
              <button type="button" class="modal-primary danger" id="confirm-delete-channel-from-settings">Eliminar canal</button>
            </div>
          </div>
        `
      });
      document.getElementById('cancel-delete-channel')?.addEventListener('click', closeModal);
      document.getElementById('confirm-delete-channel-from-settings')?.addEventListener('click', async () => {
        try {
          await api.deleteChannel(draftServer.id, channel.id);
          const fresh = await api.getServer(draftServer.id);
          refreshServerState(fresh.server ? { ...fresh.server, channels: fresh.channels || [], members: fresh.members || [] } : { ...draftServer, channels: fresh.channels || [], members: fresh.members || [] });
          closeModal();
          pushToast('Canal eliminado', 'success');
          activeTab = 'channels';
          renderActiveTab();
        } catch (err) {
          pushToast(err.message, 'error');
        }
      });
    }));
  };

  const renderActiveTab = () => {
    const panel = document.getElementById('server-settings-panel');
    const nav = document.getElementById('server-settings-nav');
    if (!panel) return;
    panel.innerHTML = activeTab === 'channels' ? renderChannelsTab() : renderGeneralTab();
    nav?.querySelectorAll('[data-server-settings-tab]').forEach(btn => btn.classList.toggle('is-active', btn.dataset.serverSettingsTab === activeTab));
    if (activeTab === 'general') bindGeneral();
    else bindChannels();
  };

  openModal({
    title: 'Ajustes del servidor',
    content: renderSettingsSkeleton()
  });

  try {
    const fresh = await api.getServer(draftServer.id);
    draftServer = normalizeServerRecord(fresh.server || fresh, draftServer);
    canEdit = currentUserCanEditServer(draftServer);
  } catch {
    // Keep the cached server data visible if the refresh fails.
  }

  const modalBody = document.querySelector('#modal-root .modal-body');
  if (modalBody) {
    modalBody.innerHTML = `
      <div class="settings-modal-shell server-settings-shell">
        <nav class="settings-modal-nav server-settings-nav" id="server-settings-nav" aria-label="Secciones de ajustes del servidor">
          <button type="button" class="settings-nav-item is-active" data-server-settings-tab="general">General</button>
          <button type="button" class="settings-nav-item" data-server-settings-tab="channels">Canales</button>
        </nav>
        <div class="settings-modal-panel" id="server-settings-panel"></div>
      </div>
    `;
  }

  const nav = document.getElementById('server-settings-nav');
  nav?.addEventListener('click', ev => {
    const btn = ev.target.closest('[data-server-settings-tab]');
    if (!btn) return;
    activeTab = btn.dataset.serverSettingsTab || 'general';
    renderActiveTab();
  });

  renderActiveTab();
}
