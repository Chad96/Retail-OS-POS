/**
 * Registers the application-shell service worker and surfaces update
 * availability without forcing a reload underneath an active user action.
 * The caller decides when `applyUpdate()` is invoked (e.g. a dismissible
 * toast), satisfying the "never interrupt checkout" requirement.
 *
 * @param {{ onUpdateAvailable?: () => void }} [handlers]
 * @returns {Promise<ServiceWorkerRegistration | null>}
 */
export async function registerServiceWorker(handlers = {}) {
  if (!('serviceWorker' in navigator)) {
    return null;
  }

  const registration = await navigator.serviceWorker.register('/sw.js');

  registration.addEventListener('updatefound', () => {
    const installingWorker = registration.installing;
    if (!installingWorker) {
      return;
    }

    installingWorker.addEventListener('statechange', () => {
      const hasExistingController = Boolean(navigator.serviceWorker.controller);
      if (installingWorker.state === 'installed' && hasExistingController) {
        handlers.onUpdateAvailable?.();
      }
    });
  });

  let hasReloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (hasReloaded) {
      return;
    }
    hasReloaded = true;
    window.location.reload();
  });

  return registration;
}

/**
 * Tells the waiting service worker to take over immediately. Pair with a
 * controllerchange-triggered reload (see above) so the user lands on the
 * new version deliberately rather than mid-request.
 *
 * @param {ServiceWorkerRegistration} registration
 */
export function applyServiceWorkerUpdate(registration) {
  registration.waiting?.postMessage({ type: 'SKIP_WAITING' });
}
