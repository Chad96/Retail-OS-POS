import { toast } from '../../components/toast/toast.js';
import {
  applyServiceWorkerUpdate,
  registerServiceWorker,
} from '../../core/offline/register-service-worker.js';

/**
 * Registers the service worker and, when a new version has installed, shows
 * a persistent toast. The app only reloads when the user presses "Reload",
 * so an update can never interrupt a cashier mid-sale.
 */
export function setupServiceWorkerUpdates() {
  return registerServiceWorker({
    onUpdateAvailable: (registration) => {
      toast.show({
        title: 'Update available',
        message:
          'A new version of RetailOS is ready. Reload when you are not in the middle of a sale.',
        tone: 'info',
        duration: 0,
        action: { label: 'Reload now', onClick: () => applyServiceWorkerUpdate(registration) },
      });
    },
  }).catch((error) => {
    console.error('Service worker registration failed:', error);
    return null;
  });
}
