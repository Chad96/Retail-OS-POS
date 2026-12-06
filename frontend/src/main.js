import '@fontsource-variable/inter';
import './styles/index.css';
import { startApp } from './app/app.js';
import { setupServiceWorkerUpdates } from './app/services/sw-update.js';
import { getHealth } from './core/api/client.js';
import {
  getMe,
  getOfflineSettings,
  getOfflineSnapshot,
  listBranches,
  sendOfflineSale,
} from './core/api/resources.js';
import { createAuthStore } from './core/auth/auth-store.js';
import { createSupabaseBrowserClient } from './core/auth/supabase-client.js';
import { createWorkspaceStore } from './core/auth/workspace-store.js';
import { createOfflineService } from './core/offline/offline-service.js';
import { isOfflineStorageSupported, openOfflineStore } from './core/offline/offline-db.js';

const root = document.getElementById('app');
if (!root) throw new Error('Missing #app root element');

const auth = createAuthStore(createSupabaseBrowserClient());
const workspace = createWorkspaceStore({ api: { getMe, listBranches } });

const offline = createOfflineService({
  auth,
  workspace,
  api: {
    getSettings: getOfflineSettings,
    getSnapshot: getOfflineSnapshot,
    sendSale: sendOfflineSale,
  },
  businessName: () => {
    const { memberships, activeBusinessId } = workspace.getState();
    return memberships.find((m) => m.businessId === activeBusinessId)?.businessName ?? '';
  },
  openStore: openOfflineStore,
  supported: isOfflineStorageSupported(),
});

startApp(root, { getHealth, auth, workspace, offline });

// Skipped in development to avoid stale-cache confusion while iterating.
if (import.meta.env.PROD) {
  void setupServiceWorkerUpdates();
}
