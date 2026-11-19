import '@fontsource-variable/inter';
import './styles/index.css';
import { startApp } from './app/app.js';
import { setupServiceWorkerUpdates } from './app/services/sw-update.js';
import { getHealth } from './core/api/client.js';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app root element');

startApp(root, { getHealth });

// Skipped in development to avoid stale-cache confusion while iterating.
if (import.meta.env.PROD) {
  void setupServiceWorkerUpdates();
}
