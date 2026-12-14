import { startApp } from './app.js';
import { installClientErrorHandlers, reportClientError } from './services/errorReporter.js';

installClientErrorHandlers();

startApp().catch(async err => {
  console.error(err);
  await reportClientError(err, 'bootstrap.startApp');
  const root = document.getElementById('app');
  const message = err?.message || 'Application failed to start';
  if (root) {
    const pre = document.createElement?.('pre');
    if (pre?.textContent !== undefined) {
      pre.className = 'fatal-error';
      pre.textContent = message;
      root.replaceChildren(pre);
    } else {
      root.innerHTML = `<pre class="fatal-error">${String(message).replace(/[&<>"]/g, m => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[m] || m))}</pre>`;
    }
  }
});
