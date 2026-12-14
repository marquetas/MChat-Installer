function normalizeCombo(combo) {
  return String(combo || '').trim().toLowerCase().replace(/\s+/g, '');
}

export function formatHotkey(combo) {
  return String(combo || '').trim().replace(/\s*\+\s*/g, '+').replace(/ctrl/ig, 'Ctrl').replace(/shift/ig, 'Shift').replace(/alt/ig, 'Alt').replace(/meta/ig, 'Cmd');
}

export function matchesHotkey(event, combo) {
  const normalized = normalizeCombo(combo);
  if (!normalized) return false;
  const parts = normalized.split('+').filter(Boolean);
  const key = String(event.key || '').toLowerCase();
  const required = {
    ctrl: parts.includes('ctrl'),
    shift: parts.includes('shift'),
    alt: parts.includes('alt'),
    meta: parts.includes('meta') || parts.includes('cmd') || parts.includes('command')
  };
  const keyPart = parts.find(part => !['ctrl', 'shift', 'alt', 'meta', 'cmd', 'command'].includes(part)) || '';
  if (required.ctrl !== event.ctrlKey) return false;
  if (required.shift !== event.shiftKey) return false;
  if (required.alt !== event.altKey) return false;
  if (required.meta !== event.metaKey) return false;
  if (!keyPart) return false;
  if (keyPart === 'escape') return key === 'escape';
  if (keyPart.length === 1) return key === keyPart;
  return key === keyPart;
}

export function isEditableTarget(target) {
  const el = target?.closest?.('input, textarea, select, [contenteditable="true"]');
  return Boolean(el);
}
