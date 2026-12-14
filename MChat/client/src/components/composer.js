import { debounce } from '../utils/debounce.js';
import { renderIcon } from '../utils/icons.js';

function sendIconMarkup() {
  return renderIcon('send', 'composer-send-icon');
}

function attachIconMarkup() {
  return renderIcon('attachment', 'composer-attach-icon');
}

function escapeRegExp(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeMentionLabel(candidate) {
  const username = String(candidate?.username || '').trim();
  if (!username) return '';
  return username;
}

function normalizeMentionCandidate(candidate = {}) {
  const username = String(candidate.username || candidate.label || candidate.id || '').trim();
  const tag = String(candidate.tag || '').trim();
  const label = tag ? `${username}#${tag}` : username;
  const search = [username, tag, label, `@${username}`, `@${label}`]
    .map(value => String(value || '').toLowerCase())
    .filter(Boolean);
  return { ...candidate, username, tag, label, search };
}

let activeReplyTarget = null;

function setPreviewVisible(el, visible) {
  if (!el) return;
  el.hidden = !visible;
  el.style.display = visible ? '' : 'none';
}

function escapeAttr(value) {
  return String(value || '').replace(/[&<>"]/g, s => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[s] || s));
}

function formatReplyPreview(message) {
  if (!message) return '';
  const author = String(message.sender_username || message.sender_name || 'Usuario');
  const content = String(message.content || '').replace(/\s+/g, ' ').trim() || 'Archivo adjunto';
  const excerpt = content.length > 120 ? `${content.slice(0, 117)}…` : content;
  return `
    <div class="composer-reply-preview-body" data-reply-message-id="${escapeAttr(message.id || '')}">
      <div class="composer-reply-preview-line"></div>
      <div class="composer-reply-preview-copy">
        <span class="composer-reply-label">Respondiendo a</span>
        <strong>${escapeAttr(author)}</strong>
        <span>${escapeAttr(excerpt)}</span>
      </div>
    </div>
    <button type="button" class="composer-reply-clear" id="composer-reply-clear" aria-label="Quitar respuesta">${renderIcon('close')}</button>
  `;
}

function syncReplyPreviewDom() {
  const root = document.getElementById('composer-reply-preview');
  if (!root) return;
  if (!activeReplyTarget) {
    setPreviewVisible(root, false);
    root.innerHTML = '';
    return;
  }
  setPreviewVisible(root, true);
  root.innerHTML = formatReplyPreview(activeReplyTarget);
  root.querySelector('#composer-reply-clear')?.addEventListener('click', () => clearComposerReplyTarget());
}

export function setComposerReplyTarget(message) {
  activeReplyTarget = message ? {
    id: message.id,
    sender_id: message.sender_id,
    sender_username: message.sender_username,
    content: message.content
  } : null;
  syncReplyPreviewDom();
}

export function clearComposerReplyTarget() {
  activeReplyTarget = null;
  syncReplyPreviewDom();
}

function renderMentionItem(candidate) {
  const display = String(candidate.username || normalizeMentionLabel(candidate) || 'Usuario');
  const tag = String(candidate.tag || '').trim();
  const subtitle = candidate.id === 'everyone'
    ? 'Mencionar a todos'
    : `${tag ? `#${tag} · ` : ''}${candidate.bio || candidate.status || 'Usuario'}`;
  return `
    <button type="button" class="composer-mention-item" data-mention-id="${escapeAttr(candidate.id)}" data-mention-label="${escapeAttr(display)}" data-mention-username="${escapeAttr(candidate.username || '')}" data-mention-tag="${escapeAttr(tag)}">
      <span class="composer-mention-avatar">${candidate.id === 'everyone' ? '@' : (candidate.avatar_url ? `<img src="${escapeAttr(candidate.avatar_url)}" alt="">` : escapeAttr((candidate.username || '?').slice(0, 1).toUpperCase()))}</span>
      <span class="composer-mention-meta">
        <strong>${escapeAttr(display)}</strong>
        <span>${escapeAttr(subtitle)}</span>
      </span>
    </button>
  `;
}

function renderAttachmentPreviewItem(embed, index) {
  if (!embed) return '';
  const fileName = String(embed.file_name || embed.name || 'Archivo');
  const fileSize = Number(embed.file_size || embed.size || 0);
  const sizeLabel = fileSize ? `${Math.max(1, Math.round(fileSize / 1024))} KB` : 'Archivo';
  const imageUrl = /^image\//i.test(String(embed.mime_type || '')) ? (embed.file_url || embed.url || '') : '';
  return `
    <div class="composer-attachment-pill" title="${escapeAttr(fileName)}">
      ${imageUrl ? `<img class="composer-attachment-thumb" src="${escapeAttr(imageUrl)}" alt="">` : `<span class="composer-attachment-icon" aria-hidden="true">${renderIcon('attachment', 'composer-attachment-icon-svg')}</span>`}
      <span class="composer-attachment-meta">
        <strong>${escapeAttr(fileName)}</strong>
        <span>${escapeAttr(sizeLabel)}</span>
      </span>
      <button type="button" class="composer-attachment-clear" data-attachment-index="${escapeAttr(String(index))}" aria-label="Quitar archivo">${renderIcon('close')}</button>
    </div>
  `;
}

function renderAttachmentPreviewList(attachments = []) {
  return (Array.isArray(attachments) ? attachments : [])
    .map((embed, index) => renderAttachmentPreviewItem(embed, index))
    .filter(Boolean)
    .join('');
}

function isFileLike(obj) {
  return obj && typeof obj === 'object' && typeof obj.name === 'string' && typeof obj.size === 'number';
}

async function readEntryFiles(entry) {
  if (!entry) return [];
  if (entry.isFile) {
    return await new Promise(resolve => {
      entry.file(file => resolve(file ? [file] : []), () => resolve([]));
    });
  }
  if (!entry.isDirectory) return [];
  const reader = entry.createReader();
  const files = [];
  while (true) {
    // eslint-disable-next-line no-await-in-loop
    const batch = await new Promise(resolve => reader.readEntries(resolve, () => resolve([])));
    if (!batch?.length) break;
    for (const child of batch) {
      // eslint-disable-next-line no-await-in-loop
      files.push(...await readEntryFiles(child));
    }
  }
  return files;
}

async function extractFilesFromDataTransfer(dataTransfer) {
  if (!dataTransfer) return [];
  const items = Array.from(dataTransfer.items || []);
  const hasEntries = items.some(item => typeof item.webkitGetAsEntry === 'function');
  if (hasEntries) {
    const files = [];
    for (const item of items) {
      if (item.kind !== 'file') continue;
      const entry = item.webkitGetAsEntry?.();
      if (!entry) {
        const file = item.getAsFile?.();
        if (file) files.push(file);
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      files.push(...await readEntryFiles(entry));
    }
    return files.filter(isFileLike);
  }
  return Array.from(dataTransfer.files || []).filter(isFileLike);
}

function extractFilesFromClipboard(clipboardData) {
  if (!clipboardData) return [];
  const files = [];
  for (const item of Array.from(clipboardData.items || [])) {
    if (item.kind !== 'file') continue;
    const file = item.getAsFile?.();
    if (file) files.push(file);
  }
  if (!files.length && clipboardData.files?.length) {
    files.push(...Array.from(clipboardData.files).filter(isFileLike));
  }
  return files;
}

function eventContainsFilePayload(ev) {
  const dataTransfer = ev?.dataTransfer;
  if (!dataTransfer) return false;
  if (Array.from(dataTransfer.files || []).some(isFileLike)) return true;
  return Array.from(dataTransfer.items || []).some(item => item.kind === 'file');
}

export function serializeComposerContent(text, mentionCandidates = []) {
  let output = String(text || '');
  const sorted = [...mentionCandidates]
    .map(candidate => ({ ...candidate, username: String(candidate?.username || '').trim(), label: normalizeMentionLabel(candidate) }))
    .filter(candidate => candidate.id && candidate.username)
    .sort((a, b) => Math.max(b.label.length, b.username.length) - Math.max(a.label.length, a.username.length));

  for (const candidate of sorted) {
    if (candidate.label && candidate.label !== candidate.username) {
      const tagged = escapeRegExp(candidate.label);
      const taggedPattern = new RegExp(`(^|\\s)@${tagged}(?=\\s|$)`, 'g');
      output = output.replace(taggedPattern, `$1<@${candidate.id}>`);
    }
    const username = escapeRegExp(candidate.username);
    const pattern = new RegExp(`(^|\\s)@${username}(?=\\s|$)`, 'g');
    output = output.replace(pattern, `$1<@${candidate.id}>`);
  }

  return output;
}

export function renderComposer() {
  return `
    <form class="composer" id="composer-form" autocomplete="off" novalidate>
      <div class="composer-box">
        <input id="composer-file-input" class="composer-file-input" type="file" multiple hidden />
        <button type="button" class="composer-attach" id="composer-attach" aria-label="Adjuntar archivo" title="Adjuntar archivo">${attachIconMarkup()}</button>
        <div class="composer-reply-preview" id="composer-reply-preview" hidden style="display:none"></div>
        <div class="composer-attachment-preview" id="composer-attachment-preview" hidden style="display:none"></div>
        <div class="composer-upload-progress" id="composer-upload-progress" hidden style="display:none">
          <div class="composer-upload-progress-bar" id="composer-upload-progress-bar"></div>
        </div>
        <textarea id="composer-input" class="composer-input" placeholder="Escribe un mensaje..."></textarea>
        <div class="composer-mention-menu" id="composer-mention-menu" hidden></div>
        <button type="button" class="composer-send composer-send-inside" id="composer-send" aria-label="Enviar mensaje" title="Enviar mensaje">
          ${sendIconMarkup()}
        </button>
      </div>
      <div class="composer-drop-overlay" id="composer-drop-overlay" hidden aria-hidden="true">
        <div class="composer-drop-overlay-card">
          <span class="composer-drop-overlay-title">Suelta los archivos para enviarlos</span>
          <span class="composer-drop-overlay-copy">Se adjuntarán directamente al chat.</span>
        </div>
      </div>
    </form>
  `;
}

export function attachComposerHandlers({
  onSend,
  onTyping,
  onRateLimit,
  onAttach,
  onAttachProgress,
  onAttachError,
  mentionCandidates = [],
  allowEveryoneMention = false
} = {}) {
  const form = document.getElementById('composer-form');
  const input = document.getElementById('composer-input');
  const sendBtn = document.getElementById('composer-send');
  const menu = document.getElementById('composer-mention-menu');
  const attachBtn = document.getElementById('composer-attach');
  const fileInput = document.getElementById('composer-file-input');
  const attachmentPreview = document.getElementById('composer-attachment-preview');
  const replyPreview = document.getElementById('composer-reply-preview');
  const progressRoot = document.getElementById('composer-upload-progress');
  const progressBar = document.getElementById('composer-upload-progress-bar');
  const dropOverlay = document.getElementById('composer-drop-overlay');
  if (!form || !input || !sendBtn) return () => {};

  const typingDebounced = debounce(value => onTyping?.(value), 220);
  const maxComposerHeight = 156;
  const resizeInput = () => {
    input.style.height = 'auto';
    const next = Math.min(input.scrollHeight || 0, maxComposerHeight);
    input.style.height = `${Math.max(84, next)}px`;
    input.style.overflowY = (input.scrollHeight || 0) > maxComposerHeight ? 'auto' : 'hidden';
  };

  let sending = false;
  let burstCount = 0;
  let burstWindowStart = 0;
  let burstLockUntil = 0;
  let burstTimer = null;
  let hideMenuTimer = null;
  let pendingAttachments = [];
  let uploadProgress = 0;
  let mentionActiveIndex = -1;
  let lastSubmitSignature = '';
  let lastSubmitAt = 0;
  let dragDepth = 0;
  let dragOverlayTimer = null;

  const burstLimit = 10;
  const burstLockMs = 5000;
  const floodLockMs = 5000;

  const syncSendState = () => {
    const now = Date.now();
    const hasText = Boolean(input.value.trim());
    const hasAttachment = pendingAttachments.length > 0;
    const locked = sending || now < burstLockUntil || (uploadProgress > 0 && uploadProgress < 100);
    sendBtn.classList.toggle('is-active', (hasText || hasAttachment) && !locked);
    sendBtn.disabled = !(hasText || hasAttachment) || locked;
    sendBtn.setAttribute('aria-disabled', String(!(hasText || hasAttachment) || locked));
    input.disabled = false;
  };

  const renderAttachment = () => {
    if (!attachmentPreview) return;
    if (!pendingAttachments.length) {
      setPreviewVisible(attachmentPreview, false);
      attachmentPreview.innerHTML = '';
      return;
    }
    setPreviewVisible(attachmentPreview, true);
    attachmentPreview.innerHTML = renderAttachmentPreviewList(pendingAttachments);
    attachmentPreview.querySelectorAll('[data-attachment-index]').forEach(button => {
      button.addEventListener('click', () => {
        const idx = Number(button.dataset.attachmentIndex);
        if (!Number.isFinite(idx)) return;
        pendingAttachments = pendingAttachments.filter((_, index) => index !== idx);
        renderAttachment();
        syncSendState();
        input.focus();
      });
    });
  };

  const renderUploadProgress = () => {
    const pct = Math.max(0, Math.min(100, Number(uploadProgress || 0)));
    if (!progressRoot || !progressBar) return;
    if (pct <= 0 || pct >= 100) {
      setPreviewVisible(progressRoot, false);
      progressBar.style.width = '0%';
      return;
    }
    setPreviewVisible(progressRoot, true);
    progressBar.style.width = `${pct}%`;
  };

  const setDropOverlayVisible = visible => {
    if (!dropOverlay) return;
    setPreviewVisible(dropOverlay, visible);
  };

  const clearDragOverlayTimer = () => {
    if (dragOverlayTimer) {
      clearTimeout(dragOverlayTimer);
      dragOverlayTimer = null;
    }
  };

  const scheduleDragOverlayHide = (delay = 180) => {
    clearDragOverlayTimer();
    dragOverlayTimer = setTimeout(() => {
      dragDepth = 0;
      setDropOverlayVisible(false);
      dragOverlayTimer = null;
    }, delay);
  };

  const resetDragOverlay = () => {
    clearDragOverlayTimer();
    dragDepth = 0;
    setDropOverlayVisible(false);
  };

  const handleVisibilityChange = () => {
    if (document.hidden) resetDragOverlay();
  };

  const setAttachments = async files => {
    const queue = Array.from(files || []).filter(isFileLike);
    if (!queue.length) return [];
    const uploaded = [];
    const total = queue.length;

    for (let i = 0; i < queue.length; i += 1) {
      const file = queue[i];
      // eslint-disable-next-line no-await-in-loop
      const result = await onAttach?.(file, progress => {
        const percent = Number(progress || 0);
        const overall = Math.max(0, Math.min(100, (((i + (percent / 100)) / total) * 100)));
        uploadProgress = overall;
        renderUploadProgress();
        onAttachProgress?.(uploadProgress);
      });
      if (result) uploaded.push(result);
      uploadProgress = Math.round(((i + 1) / total) * 100);
      renderUploadProgress();
      onAttachProgress?.(uploadProgress);
    }

    pendingAttachments = [...pendingAttachments, ...uploaded];
    renderAttachment();
    uploadProgress = 0;
    renderUploadProgress();
    syncSendState();
    return uploaded;
  };

  const hideMenu = () => {
    if (!menu) return;
    menu.hidden = true;
    menu.innerHTML = '';
    mentionActiveIndex = -1;
  };

  const placeMenu = () => {
    if (!menu || menu.hidden) return;
    const box = input.getBoundingClientRect();
    const host = form.getBoundingClientRect();
    menu.style.left = '0px';
    menu.style.top = `${Math.max(0, box.bottom - host.top + 8)}px`;
    menu.style.width = `${Math.max(240, Math.min(box.width, 320))}px`;
  };

  const updateMentionMenu = () => {
    if (!menu) return;
    const cursor = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
    const before = input.value.slice(0, cursor);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) {
      hideMenu();
      return;
    }
    const query = String(match[1] || '').toLowerCase();
    const candidates = [
      ...(allowEveryoneMention ? [{ id: 'everyone', username: 'everyone', tag: '', bio: 'Mencionar a todos' }] : []),
      ...mentionCandidates
    ].filter(Boolean).map(normalizeMentionCandidate);

    const filtered = candidates
      .map(candidate => {
        const terms = Array.isArray(candidate.search) ? candidate.search : [];
        const starts = !query || terms.some(term => term.startsWith(query));
        const contains = !starts && (!query || terms.some(term => term.includes(query)));
        return { candidate, starts, contains };
      })
      .filter(row => row.starts || row.contains)
      .sort((a, b) => {
        const aPriority = a.candidate.id === 'everyone' ? 2 : 0;
        const bPriority = b.candidate.id === 'everyone' ? 2 : 0;
        return aPriority - bPriority || Number(b.starts) - Number(a.starts) || String(a.candidate.label || '').localeCompare(String(b.candidate.label || ''), 'es');
      })
      .slice(0, 8)
      .map(row => row.candidate);

    if (!filtered.length) {
      hideMenu();
      return;
    }

    menu.hidden = false;
    mentionActiveIndex = Math.max(0, Math.min(mentionActiveIndex, filtered.length - 1));
    menu.innerHTML = `
      <div class="composer-mention-header">
        <span class="composer-mention-header-kicker">Menciones</span>
        <span class="composer-mention-header-hint">Selecciona con ↑ ↓ y Enter</span>
      </div>
      ${filtered.map((candidate, index) => renderMentionItem(candidate).replace('class="composer-mention-item"', `class="composer-mention-item ${index === mentionActiveIndex ? 'is-active' : ''}"`)).join('')}
    `;
    placeMenu();
  };

  const insertMention = candidate => {
    const cursor = typeof input.selectionStart === 'number' ? input.selectionStart : input.value.length;
    const before = input.value.slice(0, cursor);
    const after = input.value.slice(input.selectionEnd || cursor);
    const match = before.match(/(?:^|\s)@([^\s@]*)$/);
    if (!match) return;
    const start = match.index != null ? match.index : before.lastIndexOf(match[0]);
    const prefix = before.slice(0, start);
    const insertLabel = candidate.id === 'everyone' ? '@everyone' : `@${String(candidate.username || candidate.label || candidate.id || '').trim()}`;
    input.value = `${prefix}${insertLabel} ${after}`.replace(/\s{2,}/g, ' ');
    const caret = (prefix + insertLabel + ' ').length;
    input.focus();
    input.setSelectionRange(caret, caret);
    hideMenu();
    typingDebounced(input.value);
    syncSendState();
  };

  const resetBurstState = () => {
    burstCount = 0;
    burstWindowStart = 0;
    if (burstTimer) {
      clearTimeout(burstTimer);
      burstTimer = 0;
    }
  };

  const startBurstCooldown = (ms = burstLockMs, notify = false) => {
    burstLockUntil = Date.now() + ms;
    if (burstTimer) clearTimeout(burstTimer);
    burstTimer = setTimeout(() => {
      burstLockUntil = 0;
      syncSendState();
    }, ms);
    if (notify) {
      onRateLimit?.({ ms, limit: burstLimit, force: true });
    }
    syncSendState();
  };

  const registerSuccessfulSend = () => {
    const now = Date.now();
    burstCount += 1;
    burstWindowStart = now;
    if (burstTimer) clearTimeout(burstTimer);
    burstTimer = setTimeout(() => {
      resetBurstState();
      syncSendState();
    }, 15000);
    if (burstCount >= burstLimit) {
      resetBurstState();
      startBurstCooldown(floodLockMs, true);
    }
  };

  const submitMessage = async () => {
    const text = input.value.trim();
    const attachments = pendingAttachments.slice();
    const payload = attachments.length ? { attachments } : {};
    const replySnapshot = activeReplyTarget ? { ...activeReplyTarget } : null;
    if (replySnapshot?.id) payload.replyToId = replySnapshot.id;
    if ((!text && !attachments.length) || sending || Date.now() < burstLockUntil) return;

    const signature = [
      text,
      payload.replyToId || '',
      attachments.map(item => item?.id || item?.file_url || item?.name || '').join('|')
    ].join('::');
    const now = Date.now();
    if (signature === lastSubmitSignature && (now - lastSubmitAt) < 650) return;
    lastSubmitSignature = signature;
    lastSubmitAt = now;

    const draftText = input.value;
    const draftAttachments = pendingAttachments.slice();
    const draftReplyTarget = replySnapshot;

    sending = true;
    syncSendState();

    input.value = '';
    resizeInput();
    pendingAttachments = [];
    clearComposerReplyTarget();
    renderAttachment();
    typingDebounced('');
    hideMenu();
    syncSendState();

    try {
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      await onSend?.(text, payload);
      registerSuccessfulSend();
      input.focus();
    } catch (err) {
      input.value = draftText;
      pendingAttachments = draftAttachments;
      if (draftReplyTarget) {
        setComposerReplyTarget(draftReplyTarget);
      } else {
        clearComposerReplyTarget();
      }
      renderAttachment();
      resizeInput();
      typingDebounced(draftText);
      syncSendState();
      throw err;
    } finally {
      sending = false;
      syncSendState();
    }
  };

  const handleInput = () => {
    resizeInput();
    typingDebounced(input.value);
    syncSendState();
    mentionActiveIndex = 0;
    updateMentionMenu();
  };

  const handleKeyDown = ev => {
    if (ev.key === 'Escape') {
      hideMenu();
      return;
    }
    if (menu && !menu.hidden && ['ArrowDown', 'ArrowUp', 'Enter', 'Tab'].includes(ev.key)) {
      const items = [...menu.querySelectorAll('[data-mention-id]')];
      if (ev.key === 'ArrowDown') {
        ev.preventDefault();
        mentionActiveIndex = items.length ? (mentionActiveIndex + 1) % items.length : -1;
        items.forEach((item, idx) => item.classList.toggle('is-active', idx === mentionActiveIndex));
        items[mentionActiveIndex]?.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      if (ev.key === 'ArrowUp') {
        ev.preventDefault();
        mentionActiveIndex = items.length ? (mentionActiveIndex - 1 + items.length) % items.length : -1;
        items.forEach((item, idx) => item.classList.toggle('is-active', idx === mentionActiveIndex));
        items[mentionActiveIndex]?.scrollIntoView?.({ block: 'nearest' });
        return;
      }
      if (ev.key === 'Tab' || ev.key === 'Enter') {
        const active = items[Math.max(0, mentionActiveIndex)] || items[0];
        if (active) {
          ev.preventDefault();
          ev.stopPropagation();
          insertMention({
            id: active.dataset.mentionId,
            label: active.dataset.mentionLabel,
            username: active.dataset.mentionUsername || active.dataset.mentionLabel?.split('#')[0] || active.dataset.mentionLabel,
            tag: active.dataset.mentionTag || (active.dataset.mentionLabel?.includes('#') ? active.dataset.mentionLabel.split('#')[1] : '')
          });
          return;
        }
      }
    }
    if (ev.key === 'ArrowUp' && !ev.shiftKey && !ev.altKey && !ev.metaKey && !ev.ctrlKey && input.selectionStart === 0 && input.selectionEnd === 0 && !String(input.value || '').trim()) {
      const handled = window.__MB_EDIT_LAST_MESSAGE__?.();
      if (handled) {
        ev.preventDefault();
        ev.stopPropagation();
      }
      return;
    }
    if (ev.key === 'Enter' && !ev.shiftKey) {
      if (ev.repeat) return;
      ev.preventDefault();
      ev.stopPropagation();
      void submitMessage();
    }
  };

  const handleSubmit = async ev => {
    ev.preventDefault();
    ev.stopPropagation();
    await submitMessage();
  };

  const handleClick = async ev => {
    ev.preventDefault();
    ev.stopPropagation();
    await submitMessage();
  };

  const handleSelection = () => {
    mentionActiveIndex = 0;
    updateMentionMenu();
  };

  const handleMenuClick = ev => {
    const btn = ev.target.closest('[data-mention-id]');
    if (!btn) return;
    insertMention({
      id: btn.dataset.mentionId,
      label: btn.dataset.mentionLabel,
      username: btn.dataset.mentionUsername || btn.dataset.mentionLabel?.split('#')[0] || btn.dataset.mentionLabel,
      tag: btn.dataset.mentionTag || (btn.dataset.mentionLabel?.includes('#') ? btn.dataset.mentionLabel.split('#')[1] : '')
    });
  };

  const closeMenuLater = () => {
    clearTimeout(hideMenuTimer);
    hideMenuTimer = setTimeout(() => hideMenu(), 120);
  };

  const handleAttachClick = () => fileInput?.click();

  const handleFileChange = async () => {
    const files = Array.from(fileInput.files || []);
    if (!files.length) return;
    try {
      await setAttachments(files);
    } catch (err) {
      pendingAttachments = [];
      renderAttachment();
      syncSendState();
      onAttachError?.(err);
    } finally {
      if (fileInput) fileInput.value = '';
    }
  };

  const handlePaste = async ev => {
    const files = extractFilesFromClipboard(ev.clipboardData);
    if (!files.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    try {
      await setAttachments(files);
    } catch (err) {
      onAttachError?.(err);
    }
  };

  const handleDragEnter = ev => {
    if (!eventContainsFilePayload(ev)) return;
    ev.preventDefault();
    dragDepth += 1;
    setDropOverlayVisible(true);
    scheduleDragOverlayHide();
  };

  const handleDragOver = ev => {
    if (!eventContainsFilePayload(ev)) return;
    ev.preventDefault();
    ev.dataTransfer.dropEffect = 'copy';
    setDropOverlayVisible(true);
    scheduleDragOverlayHide();
  };

  const handleDragLeave = ev => {
    if (!eventContainsFilePayload(ev)) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) scheduleDragOverlayHide(40);
  };

  const handleDrop = async ev => {
    if (!eventContainsFilePayload(ev)) return;
    ev.preventDefault();
    ev.stopPropagation();
    resetDragOverlay();
    const files = await extractFilesFromDataTransfer(ev.dataTransfer);
    if (!files.length) return;
    try {
      await setAttachments(files);
    } catch (err) {
      onAttachError?.(err);
    }
  };

  input.style.overflowAnchor = 'none';
  resizeInput();
  attachBtn?.addEventListener('click', handleAttachClick);
  fileInput?.addEventListener('change', handleFileChange);
  input.addEventListener('input', handleInput);
  input.addEventListener('keydown', handleKeyDown);
  input.addEventListener('keyup', handleSelection);
  input.addEventListener('click', handleSelection);
  input.addEventListener('focus', handleSelection);
  input.addEventListener('blur', closeMenuLater);
  input.addEventListener('paste', handlePaste);
  form.addEventListener('submit', handleSubmit);
  sendBtn.addEventListener('click', handleClick);
  form.addEventListener('dragenter', handleDragEnter);
  form.addEventListener('dragover', handleDragOver);
  form.addEventListener('dragleave', handleDragLeave);
  form.addEventListener('drop', handleDrop);
  window.addEventListener('dragend', resetDragOverlay, true);
  window.addEventListener('drop', resetDragOverlay, true);
  window.addEventListener('blur', resetDragOverlay, true);
  document.addEventListener('visibilitychange', handleVisibilityChange, true);
  menu?.addEventListener('mousedown', ev => ev.preventDefault());
  menu?.addEventListener('click', handleMenuClick);
  syncSendState();
  syncReplyPreviewDom();
  setDropOverlayVisible(false);

  return () => {
    attachBtn?.removeEventListener('click', handleAttachClick);
    fileInput?.removeEventListener('change', handleFileChange);
    input.removeEventListener('input', handleInput);
    input.removeEventListener('keydown', handleKeyDown);
    input.removeEventListener('keyup', handleSelection);
    input.removeEventListener('click', handleSelection);
    input.removeEventListener('focus', handleSelection);
    input.removeEventListener('blur', closeMenuLater);
    input.removeEventListener('paste', handlePaste);
    form.removeEventListener('submit', handleSubmit);
    sendBtn.removeEventListener('click', handleClick);
    form.removeEventListener('dragenter', handleDragEnter);
    form.removeEventListener('dragover', handleDragOver);
    form.removeEventListener('dragleave', handleDragLeave);
    form.removeEventListener('drop', handleDrop);
    window.removeEventListener('dragend', resetDragOverlay, true);
    window.removeEventListener('drop', resetDragOverlay, true);
    window.removeEventListener('blur', resetDragOverlay, true);
    document.removeEventListener('visibilitychange', handleVisibilityChange, true);
    if (dragOverlayTimer) clearTimeout(dragOverlayTimer);
    menu?.removeEventListener('click', handleMenuClick);
    if (burstTimer) clearTimeout(burstTimer);
    if (hideMenuTimer) clearTimeout(hideMenuTimer);
    clearComposerReplyTarget();
  };
}
