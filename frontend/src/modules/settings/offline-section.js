import { h, replaceChildren } from '../../core/dom/h.js';
import { getOfflineSettings, setOfflineSettings } from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { describeAge } from '../../core/offline/catalogue-cache.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createSelect } from '../../components/form/select.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { toast } from '../../components/toast/toast.js';
import './settings.css';

const KEEP_FOR = [1, 3, 7, 14, 30];

const FRESHNESS = {
  none: { label: 'Not downloaded', tone: /** @type {const} */ ('neutral') },
  fresh: { label: 'Up to date', tone: /** @type {const} */ ('success') },
  stale: { label: 'Due for a refresh', tone: /** @type {const} */ ('warning') },
  expired: { label: 'Too old to sell from', tone: /** @type {const} */ ('danger') },
};

/** @param {number | null} bytes */
const formatBytes = (bytes) =>
  bytes === null
    ? ''
    : bytes < 1_048_576
      ? `${Math.max(1, Math.round(bytes / 1024))} KB`
      : `${(bytes / 1_048_576).toFixed(1)} MB`;

/**
 * Offline selling: the owner's switch, and what is kept on this device. Phase 9a only keeps
 * the catalogue; selling while disconnected arrives in 9b.
 *
 * @param {{
 *   workspace: import('../../core/auth/workspace-store.js').WorkspaceStore,
 *   offline: import('../../core/offline/offline-service.js').OfflineService,
 * }} deps
 * @returns {{ el: HTMLElement, destroy: () => void }}
 */
export function createOfflineSection({ workspace, offline }) {
  const canManage = workspace.can('business.manage');
  const policyBody = h('div', { class: 'surface__body' });
  const deviceBody = h('div', { class: 'surface__body' });

  // --- the owner's decision ----------------------------------------------------------------
  let enabled = false;
  let maxAgeDays = 7;
  let destroyed = false;

  function drawPolicy() {
    const checkbox = createCheckbox({
      label: 'Allow selling while offline',
      description:
        'A till can keep selling for cash when the internet is down, and the sales are sent to the server when it is back.',
      checked: enabled,
      disabled: !canManage,
      onChange: (checked) => {
        enabled = checked;
        keep.el.hidden = !checked;
      },
    });
    const keep = createSelect({
      label: 'Trust a downloaded catalogue for',
      options: KEEP_FOR.map((days) => ({
        value: String(days),
        label: days === 1 ? '1 day' : `${days} days`,
      })),
      value: String(maxAgeDays),
      disabled: !canManage,
      onChange: (value) => {
        maxAgeDays = Number(value);
      },
    });
    keep.el.hidden = !enabled;
    const save = createButton({
      label: 'Save',
      onClick: async () => {
        setButtonLoading(save, true);
        try {
          const saved = await setOfflineSettings({ enabled, maxAgeDays });
          enabled = saved.enabled;
          maxAgeDays = saved.maxAgeDays;
          await offline.reloadSettings();
          toast.success(enabled ? 'Offline selling is on' : 'Offline selling is off');
        } catch (error) {
          toast.error('Could not save', { message: describeApiError(error) });
        } finally {
          setButtonLoading(save, false);
        }
      },
    });
    replaceChildren(
      policyBody,
      createAlert({
        tone: 'info',
        title: 'How offline selling works',
        message:
          'Cash sales only: card payments are never accepted offline, because a card machine cannot confirm them. Prices come from the catalogue this device last downloaded. When a sale reaches the server it is priced and numbered there, and anything that differs from today’s prices or stock is flagged for a manager to review. Tills that are disconnected cannot see each other’s sales, so stock counts can be wrong until they sync.',
      }),
      h(
        'div',
        { class: 'offline-stack' },
        checkbox.el,
        keep.el,
        canManage
          ? save
          : h('p', { class: 'text-muted' }, 'Only the owner can switch offline selling on or off.'),
      ),
    );
  }

  async function loadPolicy() {
    try {
      const settings = await getOfflineSettings();
      if (destroyed) return;
      enabled = settings.enabled;
      maxAgeDays = settings.maxAgeDays;
      drawPolicy();
    } catch (error) {
      if (destroyed) return;
      replaceChildren(
        policyBody,
        createAlert({ tone: 'danger', message: describeApiError(error) }),
      );
    }
  }

  // --- what is on this device --------------------------------------------------------------
  /** @param {import('../../core/offline/offline-service.js').OfflineState} state */
  function drawDevice(state) {
    if (!state.supported) {
      replaceChildren(
        deviceBody,
        createAlert({
          tone: 'warning',
          message:
            'This browser cannot keep data for offline use, so offline selling is not available on this device.',
        }),
      );
      return;
    }
    if (!state.settings?.enabled) {
      replaceChildren(
        deviceBody,
        h(
          'p',
          { class: 'text-muted' },
          'Offline selling is off for this business, so nothing is kept on this device.',
        ),
      );
      return;
    }
    const meta = FRESHNESS[state.freshness];
    const canSell = workspace.can('sales.create');
    replaceChildren(
      deviceBody,
      h(
        'dl',
        { class: 'offline-facts' },
        h('dt', null, 'Catalogue on this device'),
        h(
          'dd',
          null,
          createBadge({ label: state.busy ? 'Downloading…' : meta.label, tone: meta.tone }),
        ),
        state.info ? h('dt', null, 'Downloaded') : null,
        state.info ? h('dd', null, describeAge(state.info.takenAt)) : null,
        state.info ? h('dt', null, 'Items') : null,
        state.info ? h('dd', null, String(state.info.itemCount)) : null,
        h('dt', null, 'Kept safe by the browser'),
        h(
          'dd',
          null,
          state.persisted === null
            ? 'Not known'
            : state.persisted
              ? 'Yes'
              : 'Not guaranteed: the browser may clear it when the device is short of space',
        ),
        state.usageBytes !== null ? h('dt', null, 'Space used by this app') : null,
        state.usageBytes !== null ? h('dd', null, formatBytes(state.usageBytes)) : null,
      ),
      state.freshness === 'expired'
        ? createAlert({
            tone: 'danger',
            message: `This catalogue is older than the ${state.settings.maxAgeDays} ${state.settings.maxAgeDays === 1 ? 'day' : 'days'} your business allows. Connect and download it again before selling offline.`,
          })
        : null,
      state.error ? createAlert({ tone: 'danger', message: state.error }) : null,
      h(
        'div',
        { class: 'offline-actions' },
        canSell
          ? createButton({
              label: state.info ? 'Download again' : 'Download catalogue',
              icon: 'download',
              disabled: state.busy,
              onClick: () => void offline.refresh(),
            })
          : null,
        state.persisted === false
          ? createButton({
              label: 'Ask the browser to keep this data',
              variant: 'secondary',
              onClick: () => void offline.requestPersistence(),
            })
          : null,
        createButton({
          label: 'Offline sales on this device',
          href: '/offline-sales',
          variant: 'ghost',
        }),
        state.info
          ? createButton({
              label: 'Remove from this device',
              icon: 'trash-2',
              variant: 'ghost',
              onClick: async () => {
                const ok = await confirmDialog({
                  title: 'Remove offline data?',
                  message:
                    'The catalogue kept on this device will be deleted. You can download it again while online.',
                  confirmLabel: 'Remove',
                  tone: 'danger',
                });
                if (ok) await offline.clearLocalData();
              },
            })
          : null,
      ),
      h(
        'p',
        { class: 'text-muted' },
        'This data lives only on this device and browser. Signing out removes it. If the device is lost or its browser data is cleared, anything not yet sent to the server is lost with it.',
      ),
    );
  }

  const unsubscribe = offline.subscribe(drawDevice);
  drawDevice(offline.getState());
  void loadPolicy();

  const section = (
    /** @type {string} */ id,
    /** @type {string} */ title,
    /** @type {string} */ intro,
    /** @type {HTMLElement} */ body,
  ) =>
    h(
      'section',
      { class: 'surface', 'aria-labelledby': id },
      h(
        'div',
        { class: 'surface__header' },
        h(
          'div',
          null,
          h('h2', { class: 'surface__title', id }, title),
          h('p', { class: 'text-muted' }, intro),
        ),
      ),
      body,
    );

  return {
    el: h(
      'div',
      { class: 'offline-stack' },
      section(
        'offline-policy',
        'Offline selling',
        'Keep tills working through a power or internet outage.',
        policyBody,
      ),
      section(
        'offline-device',
        'On this device',
        'What this browser is keeping for offline use.',
        deviceBody,
      ),
    ),
    destroy() {
      destroyed = true;
      unsubscribe();
    },
  };
}
