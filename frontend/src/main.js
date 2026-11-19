import { renderShell } from './app/shell.js';
import { registerServiceWorker } from './core/offline/register-service-worker.js';

const root = document.getElementById('app');
renderShell(root);

if (import.meta.env.PROD) {
  registerServiceWorker({
    onUpdateAvailable: () => {
      // Phase 1 replaces this with a dismissible toast component; Phase 0
      // only needs the update signal to exist and not auto-reload.
      console.info('A new version of RetailOS POS is available.');
    },
  });
}
