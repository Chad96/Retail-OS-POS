import { getHealth } from '../core/api/client.js';
import { appEvents } from '../core/events/event-bus.js';
import { CONNECTIVITY_CHANGED, initConnectivityWatcher } from '../core/events/connectivity.js';

/**
 * Renders the Phase 0 application shell: a placeholder landing view that
 * proves the frontend is served, the backend is reachable, and online/
 * offline status is tracked. Business screens (POS, products, etc.) are
 * built module-by-module from Phase 1 onward.
 *
 * @param {HTMLElement} root
 */
export function renderShell(root) {
  root.innerHTML = `
    <main class="shell">
      <header class="shell__header">
        <span class="shell__logo">RetailOS POS</span>
        <span class="shell__status" id="connectivity-status" data-online="true">Online</span>
      </header>
      <section class="shell__body">
        <h1>Foundation online</h1>
        <p>Phase 0 establishes the monorepo, PWA shell and backend health check.</p>
        <dl class="shell__status-grid">
          <dt>Backend API</dt>
          <dd id="backend-status">Checking…</dd>
        </dl>
      </section>
    </main>
  `;

  const connectivityEl = root.querySelector('#connectivity-status');
  const backendStatusEl = root.querySelector('#backend-status');

  const setConnectivity = (online) => {
    connectivityEl.textContent = online ? 'Online' : 'Offline';
    connectivityEl.dataset.online = String(online);
  };

  setConnectivity(initConnectivityWatcher());
  appEvents.on(CONNECTIVITY_CHANGED, setConnectivity);

  getHealth()
    .then((health) => {
      backendStatusEl.textContent = `Healthy (uptime ${health.uptimeSeconds}s)`;
      backendStatusEl.dataset.state = 'ok';
    })
    .catch((error) => {
      backendStatusEl.textContent = 'Unreachable';
      backendStatusEl.dataset.state = 'error';
      console.error('Backend health check failed:', error);
    });
}
