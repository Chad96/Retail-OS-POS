/**
 * Registers the application-shell service worker and surfaces update
 * availability without forcing a reload underneath an active user action.
 * The caller decides when `applyServiceWorkerUpdate()` is invoked (e.g. from
 * a toast's "Reload now" button), satisfying the "never interrupt checkout"
 * requirement.
 *
 * @param {{ onUpdateAvailable?: (registration: ServiceWorkerRegistration) => void }} [handlers]
 * @returns {Promise<ServiceWorkerRegistration | null>}
 */
export async function registerServiceWorker(handlers = {}) {
  if (!('serviceWorker' in navigator)) {
    return null;
  }

  const registration = await navigator.serviceWorker.register('/sw.js');
  // Some environments (e.g. automated browsers that block service workers)
  // resolve without a registration; there is nothing to watch then.
  if (!registration) {
    return null;
  }

  // A new version may have installed during a previous visit and still be
  // waiting (e.g. the user dismissed the prompt) — offer it again.
  if (registration.waiting && navigator.serviceWorker.controller) {
    handlers.onUpdateAvailable?.(registration);
  }

  registration.addEventListener('updatefound', () => {
    const installingWorker = registration.installing;
    if (!installingWorker) {
      return;
    }

    installingWorker.addEventListener('statechange', () => {
      const hasExistingController = Boolean(navigator.serviceWorker.controller);
      if (installingWorker.state === 'installed' && hasExistingController) {
        handlers.onUpdateAvailable?.(registration);
      }
    });
  });

  // Reload only when the user explicitly accepted an update. The first-ever
  // install also fires `controllerchange` (via clients.claim()); reloading
  // then would be a pointless interruption.
  let hasReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!updateRequested || hasReloaded) {
      return;
    }
    hasReloaded = true;
    window.location.reload();
  });

  return registration;
}

let updateRequested = false;

/**
 * Tells the waiting service worker to take over. The resulting
 * `controllerchange` reloads the page (see above), so the user lands on the
 * new version deliberately rather than mid-request.
 *
 * @param {ServiceWorkerRegistration} registration
 */
export function applyServiceWorkerUpdate(registration) {
  updateRequested = true;
  registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
}
