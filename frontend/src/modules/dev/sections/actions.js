import { h } from '../../../core/dom/h.js';
import { createButton, setButtonLoading } from '../../../components/button/button.js';
import { createBadge } from '../../../components/badge/badge.js';
import { attachTooltip } from '../../../components/tooltip/tooltip.js';
import { createDropdown } from '../../../components/dropdown/dropdown.js';
import { toast } from '../../../components/toast/toast.js';

/** @param {string} text */
const label = (text) => h('p', { class: 'gallery-label' }, text);

export function actionSections() {
  return [
    {
      id: 'buttons',
      title: 'Buttons',
      description:
        'Primary for the main action on a screen, secondary for most actions, ghost for low emphasis, danger for destructive actions.',
      render: () => {
        const loadingDemo = /** @type {HTMLButtonElement} */ (
          createButton({
            label: 'Save changes',
            variant: 'primary',
            onClick: () => {
              setButtonLoading(loadingDemo, true);
              setTimeout(() => setButtonLoading(loadingDemo, false), 1500);
            },
          })
        );
        return [
          label('Variants'),
          h(
            'div',
            { class: 'gallery-row' },
            createButton({ label: 'Primary', variant: 'primary' }),
            createButton({ label: 'Secondary' }),
            createButton({ label: 'Subtle', variant: 'subtle' }),
            createButton({ label: 'Ghost', variant: 'ghost' }),
            createButton({ label: 'Delete', variant: 'danger', icon: 'trash-2' }),
          ),
          label('Sizes'),
          h(
            'div',
            { class: 'gallery-row' },
            createButton({ label: 'Small', size: 'sm', icon: 'plus' }),
            createButton({ label: 'Medium', icon: 'plus' }),
            createButton({ label: 'Large', size: 'lg', icon: 'plus' }),
            createButton({
              label: 'Charge R 249,99',
              size: 'xl',
              variant: 'primary',
              icon: 'wallet',
            }),
          ),
          label('Icon-only, disabled and loading (click "Save changes")'),
          h(
            'div',
            { class: 'gallery-row' },
            createButton({ label: 'Edit', icon: 'pencil', iconOnly: true }),
            createButton({ label: 'Download', icon: 'download', iconOnly: true, variant: 'ghost' }),
            createButton({ label: 'Disabled', disabled: true }),
            createButton({ label: 'Disabled primary', variant: 'primary', disabled: true }),
            createButton({ label: 'Loading', loading: true }),
            loadingDemo,
          ),
        ];
      },
    },
    {
      id: 'badges',
      title: 'Badges',
      description:
        'Short status labels. Text always carries the meaning; colour only reinforces it.',
      render: () => [
        h(
          'div',
          { class: 'gallery-row' },
          createBadge({ label: 'Draft' }),
          createBadge({ label: 'New', tone: 'accent' }),
          createBadge({ label: 'Paid', tone: 'success' }),
          createBadge({ label: 'Low stock', tone: 'warning' }),
          createBadge({ label: 'Refunded', tone: 'danger' }),
          createBadge({ label: 'Synced', tone: 'info' }),
        ),
        h(
          'div',
          { class: 'gallery-row' },
          createBadge({ label: 'Online', tone: 'success', dot: true }),
          createBadge({ label: 'Offline', tone: 'warning', dot: true }),
          createBadge({ label: 'Unreachable', tone: 'danger', dot: true }),
          createBadge({ label: 'Locked', icon: 'lock' }),
        ),
      ],
    },
    {
      id: 'tooltips',
      title: 'Tooltips',
      description:
        'Supplementary hints on hover and keyboard focus. Never the only place important information lives.',
      render: () => {
        const placements = /** @type {const} */ (['top', 'right', 'bottom', 'left']);
        return h(
          'div',
          { class: 'gallery-row' },
          placements.map((placement) => {
            const button = createButton({ label: `Tooltip ${placement}` });
            attachTooltip(button, `Shown on the ${placement}`, { placement });
            return button;
          }),
        );
      },
    },
    {
      id: 'dropdowns',
      title: 'Dropdown menus',
      description:
        'Menu button pattern: arrow keys move, Enter selects, Escape closes and returns focus.',
      render: () => {
        const actions = createDropdown({
          trigger: /** @type {HTMLButtonElement} */ (
            createButton({ label: 'Actions', iconEnd: 'chevron-down' })
          ),
          label: 'Product actions',
          items: [
            { label: 'Edit', icon: 'pencil', onSelect: () => toast.info('Edit selected') },
            {
              label: 'Duplicate',
              icon: 'plus',
              shortcut: 'Ctrl D',
              onSelect: () => toast.info('Duplicate selected'),
            },
            { label: 'Export (unavailable)', icon: 'download', disabled: true },
            'separator',
            {
              label: 'Delete',
              icon: 'trash-2',
              danger: true,
              onSelect: () => toast.error('Delete selected'),
            },
          ],
        });
        const more = createDropdown({
          trigger: /** @type {HTMLButtonElement} */ (
            createButton({
              label: 'More options',
              icon: 'ellipsis',
              iconOnly: true,
              variant: 'ghost',
            })
          ),
          align: 'end',
          items: [
            { heading: 'Sort by' },
            { label: 'Name', checked: true },
            { label: 'Price', checked: false },
          ],
        });
        return h('div', { class: 'gallery-row' }, actions.el, more.el);
      },
    },
  ];
}
