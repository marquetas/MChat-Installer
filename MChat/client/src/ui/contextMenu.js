let current = null;
let closeHandlers = null;

function removeCloseHandlers() {
  if (!closeHandlers) return;
  const { pointerdown, mousedown, click, contextmenu, wheel, keydown } = closeHandlers;
  document.removeEventListener('pointerdown', pointerdown, true);
  document.removeEventListener('mousedown', mousedown, true);
  document.removeEventListener('click', click, true);
  document.removeEventListener('contextmenu', contextmenu, true);
  document.removeEventListener('wheel', wheel, true);
  document.removeEventListener('keydown', keydown, true);
  closeHandlers = null;
}

export function closeContextMenu() {
  removeCloseHandlers();
  current?.remove();
  current = null;
}

function makeItemLabel(item) {
  if (item.html) return item.html;
  return item.label || '';
}

export function openContextMenu(items, x, y) {
  closeContextMenu();
  const root = document.getElementById('context-root');
  if (!root) return;
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  menu.style.left = `${x}px`;
  menu.style.top = `${y}px`;
  let dangerSplitInserted = false;

  for (const item of items) {
    if (!item) continue;
    if (item.type === 'divider') {
      const divider = document.createElement('div');
      divider.className = 'context-menu-divider';
      divider.setAttribute('role', 'separator');
      menu.appendChild(divider);
      continue;
    }
    if (item.type === 'range') {
      const wrap = document.createElement('div');
      wrap.className = 'context-menu-range';
      wrap.innerHTML = `
        <div class="context-menu-range-head">
          <span class="context-menu-range-label">${makeItemLabel(item)}</span>
          <span class="context-menu-range-value">${item.valueLabel ? String(item.valueLabel) : `${Math.round(Number(item.value || 0) * 100)}%`}</span>
        </div>
        <input class="context-menu-range-input" type="range" min="${item.min ?? 0}" max="${item.max ?? 1}" step="${item.step ?? 0.01}" value="${item.value ?? 1}" />
      `;
      const input = wrap.querySelector('input');
      input.addEventListener('input', ev => item.onInput?.(Number(ev.target.value)));
      input.addEventListener('pointerdown', ev => ev.stopPropagation());
      menu.appendChild(wrap);
      continue;
    }
    if (item.type === 'toggle') {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = `context-menu-item context-menu-toggle ${item.danger ? 'danger' : ''} ${item.checked ? 'is-checked' : ''}`;
      button.innerHTML = `${item.checked ? '<span class="context-menu-item-icon">✓</span>' : ''}<span class="context-menu-item-label">${makeItemLabel(item)}</span>`;
      button.addEventListener('pointerdown', ev => {
        ev.preventDefault();
        ev.stopPropagation();
        closeContextMenu();
        item.onClick?.();
      });
      menu.appendChild(button);
      continue;
    }
    if (item?.danger && !dangerSplitInserted && menu.children.length) {
      const divider = document.createElement('div');
      divider.className = 'context-menu-divider';
      divider.setAttribute('role', 'separator');
      menu.appendChild(divider);
      dangerSplitInserted = true;
    }
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `context-menu-item ${item.danger ? 'danger' : ''}`;
    button.innerHTML = `${item.icon ? `<span class="context-menu-item-icon">${item.icon}</span>` : ''}<span class="context-menu-item-label">${makeItemLabel(item)}</span>`;
    button.addEventListener('pointerdown', ev => {
      ev.preventDefault();
      ev.stopPropagation();
      closeContextMenu();
      item.onClick?.();
    });
    menu.appendChild(button);
  }
  current = menu;
  root.append(menu);

  const shouldIgnore = ev => {
    const target = ev?.target;
    return !!(target && menu.contains(target));
  };

  const closeIfOutside = ev => {
    if (!menu.isConnected) return;
    if (shouldIgnore(ev)) return;
    closeContextMenu();
  };

  closeHandlers = {
    pointerdown: closeIfOutside,
    mousedown: closeIfOutside,
    click: closeIfOutside,
    contextmenu: closeIfOutside,
    wheel: closeIfOutside,
    keydown: ev => {
      if (ev.key === 'Escape') closeContextMenu();
    }
  };

  setTimeout(() => {
    if (!menu.isConnected) return;
    document.addEventListener('pointerdown', closeHandlers.pointerdown, true);
    document.addEventListener('mousedown', closeHandlers.mousedown, true);
    document.addEventListener('click', closeHandlers.click, true);
    document.addEventListener('contextmenu', closeHandlers.contextmenu, true);
    document.addEventListener('wheel', closeHandlers.wheel, true);
    document.addEventListener('keydown', closeHandlers.keydown, true);
  }, 0);
}
