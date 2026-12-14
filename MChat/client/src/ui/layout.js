export function renderShell() {
  return `
    <div class="app-shell">
      <aside class="server-rail" id="server-rail"></aside>
      <aside class="sidebar" id="sidebar"></aside>
      <main class="chat" id="chat"></main>
      <aside class="members" id="members"></aside>
    </div>
    <div class="mobile-footer" id="mobile-footer"></div>
  `;
}
