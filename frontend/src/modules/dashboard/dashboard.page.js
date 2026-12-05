import { h } from '../../core/dom/h.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createBadge } from '../../components/badge/badge.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { icon } from '../../components/icon/icon.js';
import { describeSystemStatus } from '../../app/services/system-status.js';
import { CURRENT_PHASE, ROADMAP } from './roadmap.js';
import './dashboard.css';

/** @type {import('../../app/page.js').Page} */
export default {
  render(outlet, ctx) {
    const statusPanel = createStatusPanel(ctx.services.status);

    outlet.append(
      h(
        'div',
        { class: 'page' },
        createPageHeader({
          title: 'Dashboard',
          description: workspaceSummary(ctx.services.workspace),
          actions: createButton({
            label: 'Open till',
            href: '/pos',
            variant: 'primary',
            icon: 'scan-barcode',
          }),
        }),
        h(
          'div',
          { class: 'dashboard-grid' },
          h(
            'section',
            { class: 'surface dashboard-grid__wide', 'aria-labelledby': 'dash-today' },
            panelHeader('dash-today', 'Today', createBadge({ label: 'Phase 8', tone: 'neutral' })),
            createEmptyState({
              icon: 'chart-column',
              title: 'Daily totals arrive with reporting',
              description:
                'Sales, revenue and VAT totals for the day will appear here in Phase 8. Until then, every sale is under Sales, and the cash in each till is under Registers.',
              compact: true,
            }),
          ),
          statusPanel.el,
          createRoadmapPanel(),
          createShortcutsPanel(),
        ),
      ),
    );

    return statusPanel.destroy;
  },
};

/** @param {import('../../core/auth/workspace-store.js').WorkspaceStore} workspace */
function workspaceSummary(workspace) {
  const membership = workspace.getActiveMembership();
  const firstName = workspace.getState().profile?.fullName.split(' ')[0];
  const greeting = firstName ? `Welcome, ${firstName}.` : 'Welcome.';
  return membership
    ? `${greeting} You are ${membership.role.name.toLowerCase() === 'owner' ? 'the' : 'a'} ${membership.role.name.toLowerCase()} at ${membership.businessName}.`
    : greeting;
}

/**
 * @param {string} id
 * @param {string} title
 * @param {import('../../core/dom/h.js').Child} [aside]
 */
function panelHeader(id, title, aside) {
  return h(
    'div',
    { class: 'surface__header' },
    h('h2', { class: 'surface__title', id }, title),
    aside,
  );
}

/** @param {import('../../app/services/system-status.js').SystemStatusStore} status */
function createStatusPanel(status) {
  const networkValue = h('dd');
  const serverValue = h('dd');
  const checkedValue = h('dd');
  const installed = window.matchMedia?.('(display-mode: standalone)').matches;

  const refreshButton = /** @type {HTMLButtonElement} */ (
    createButton({
      label: 'Check now',
      icon: 'refresh-cw',
      size: 'sm',
      variant: 'ghost',
      onClick: async () => {
        setButtonLoading(refreshButton, true);
        await status.refresh();
        setButtonLoading(refreshButton, false);
      },
    })
  );

  const el = h(
    'section',
    { class: 'surface', 'aria-labelledby': 'dash-status' },
    panelHeader('dash-status', 'System status', refreshButton),
    h(
      'dl',
      { class: 'status-list' },
      statusRow('wifi', 'Network', networkValue),
      statusRow('server', 'RetailOS server', serverValue),
      statusRow(
        'monitor',
        'Running as',
        h('dd', null, installed ? 'Installed app' : 'Browser tab'),
      ),
      statusRow('refresh-cw', 'Last checked', checkedValue),
    ),
  );

  const unsubscribe = status.subscribe((state) => {
    networkValue.replaceChildren(
      state.network === 'online'
        ? createBadge({ label: 'Online', tone: 'success', dot: true })
        : createBadge({ label: 'Offline', tone: 'warning', dot: true }),
    );

    const summary = describeSystemStatus(state);
    serverValue.replaceChildren(
      state.api === 'ok'
        ? h(
            'span',
            { class: 'status-list__value' },
            createBadge({ label: 'Connected', tone: 'success', dot: true }),
            state.uptimeSeconds !== null
              ? h('span', { class: 'text-muted' }, `up ${formatUptime(state.uptimeSeconds)}`)
              : null,
          )
        : createBadge({
            label: state.api === 'down' ? 'Unreachable' : 'Checking…',
            tone: state.api === 'down' ? 'danger' : 'neutral',
            dot: true,
          }),
    );
    serverValue.title = summary.detail;

    checkedValue.textContent = state.checkedAt
      ? state.checkedAt.toLocaleTimeString('en-ZA', {
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        })
      : '—';
  });

  return { el, destroy: unsubscribe };
}

/**
 * @param {import('../../components/icon/icon.js').IconName} iconName
 * @param {string} label
 * @param {HTMLElement} value
 */
function statusRow(iconName, label, value) {
  return h(
    'div',
    { class: 'status-list__row' },
    h('dt', null, icon(iconName, { size: 16 }), label),
    value,
  );
}

function createRoadmapPanel() {
  const done = ROADMAP.filter((item) => item.phase < CURRENT_PHASE).length;
  return h(
    'section',
    { class: 'surface dashboard-grid__wide', 'aria-labelledby': 'dash-roadmap' },
    panelHeader(
      'dash-roadmap',
      'Build progress',
      h(
        'span',
        { class: 'text-muted tabular-nums' },
        `${done} of ${ROADMAP.length} phases complete`,
      ),
    ),
    h(
      'ol',
      { class: 'roadmap' },
      ROADMAP.map((item) => {
        const state =
          item.phase < CURRENT_PHASE
            ? 'done'
            : item.phase === CURRENT_PHASE
              ? 'current'
              : 'upcoming';
        return h(
          'li',
          { class: ['roadmap__item', `roadmap__item--${state}`] },
          h(
            'span',
            { class: 'roadmap__marker', 'aria-hidden': 'true' },
            state === 'done' ? icon('check', { size: 12, strokeWidth: 3 }) : null,
          ),
          h(
            'div',
            { class: 'roadmap__text' },
            h(
              'span',
              { class: 'roadmap__title' },
              h('span', { class: 'roadmap__phase' }, `Phase ${item.phase}`),
              h('span', { class: 'roadmap__name' }, item.title),
            ),
            h('span', { class: 'roadmap__detail' }, item.detail),
          ),
          state === 'current'
            ? createBadge({ label: item.badge ?? 'In progress', tone: 'accent' })
            : state === 'done'
              ? h('span', { class: 'sr-only' }, 'Complete')
              : null,
        );
      }),
    ),
  );
}

function createShortcutsPanel() {
  /**
   * @param {string} href
   * @param {import('../../components/icon/icon.js').IconName} iconName
   * @param {string} title
   * @param {string} detail
   */
  const shortcut = (href, iconName, title, detail) =>
    h(
      'li',
      null,
      h(
        'a',
        { class: 'shortcut', href },
        h('span', { class: 'shortcut__icon' }, icon(iconName, { size: 18 })),
        h(
          'span',
          { class: 'shortcut__text' },
          h('span', { class: 'shortcut__title' }, title),
          h('span', { class: 'shortcut__detail' }, detail),
        ),
        icon('chevron-right', { size: 16, className: 'shortcut__chevron' }),
      ),
    );

  return h(
    'section',
    { class: 'surface', 'aria-labelledby': 'dash-shortcuts' },
    panelHeader('dash-shortcuts', 'Shortcuts'),
    h(
      'ul',
      { class: 'shortcuts' },
      shortcut('/pos', 'scan-barcode', 'Till', 'The cashier screen'),
      shortcut('/settings', 'settings', 'Appearance', 'Light, dark or match the device'),
      import.meta.env.DEV
        ? shortcut('/dev/components', 'component', 'Component library', 'Development builds only')
        : null,
    ),
  );
}

/** @param {number} seconds */
function formatUptime(seconds) {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m`;
  return `${seconds}s`;
}
