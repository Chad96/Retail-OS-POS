import { h, replaceChildren } from '../../core/dom/h.js';
import {
  listRegisters,
  listShifts,
  getCurrentShift,
  updateRegister,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton } from '../../components/button/button.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createPagination } from '../../components/pagination/pagination.js';
import { createTable } from '../../components/table/table.js';
import { confirmDialog } from '../../components/overlay/confirm.js';
import { toast } from '../../components/toast/toast.js';
import { openCashMovementDialog } from './cash-movement-dialog.js';
import { describeVariance, openCloseShiftDialog } from './close-shift-dialog.js';
import { openOpenShiftDialog } from './open-shift-dialog.js';
import { openRegisterDialog } from './register-dialog.js';
import { openShiftDetailDialog } from './shift-detail-dialog.js';
import './registers.css';

const PAGE_SIZE = 15;
const when = new Intl.DateTimeFormat('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });

/**
 * Registers (tills) at the branch chosen in the branch switcher: who has each one
 * open, opening and closing your own, and the history of shifts.
 *
 * Owners and managers also add and switch off registers, see what should be in
 * any open drawer, and close a forgotten one. The server decides every one of
 * those; the buttons here only follow what the person is allowed to do.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace, offline } = ctx.services;
    const canManage = workspace.can('registers.manage');
    const canOperate = workspace.can('shifts.operate');

    let destroyed = false;
    let requestId = 0;
    let branchId = workspace.getState().activeBranchId;
    let historyPage = 1;
    let onlyReview = false;
    /** @type {import('../../core/api/resources.js').Register[]} */
    let registers = [];
    /** @type {import('../../core/api/resources.js').Shift | null} */
    let mine = null;

    const currentBranch = () => {
      const { branches, activeBranchId } = workspace.getState();
      return branches.find((b) => b.id === activeBranchId) ?? null;
    };

    // ---- Your register ----------------------------------------------------
    const myPanel = h('section', {
      class: 'registers-mine',
      'aria-labelledby': 'registers-mine-title',
    });

    function renderMine() {
      const branch = currentBranch();
      if (!branch || !canOperate) {
        replaceChildren(myPanel);
        myPanel.hidden = true;
        return;
      }
      myPanel.hidden = false;
      if (mine) {
        const shift = mine;
        replaceChildren(
          myPanel,
          h('h2', { id: 'registers-mine-title', class: 'registers-mine__title' }, 'Your register'),
          h(
            'p',
            null,
            h('strong', null, shift.register.name),
            ` has been open since ${when.format(new Date(shift.openedAt))}, started with ${formatMoney(shift.openingFloatCents)}.`,
          ),
          h(
            'div',
            { class: 'registers-mine__actions' },
            createButton({
              label: 'See this shift',
              onClick: () =>
                void openShiftDetailDialog({
                  shiftId: shift.id,
                  registerName: shift.register.name,
                  canManage,
                  onChanged: () => void refresh(),
                }),
            }),
            createButton({
              label: 'Cash in or out',
              icon: 'wallet',
              onClick: () =>
                void openCashMovementDialog({
                  shift,
                  canApprove: canManage,
                  payoutLimitCents: registers.find((r) => r.id === shift.register.id)
                    ?.payoutLimitCents,
                  onRecorded: () => void refresh(),
                }),
            }),
            createButton({
              label: 'Close register',
              variant: 'primary',
              icon: 'wallet',
              onClick: () =>
                void openCloseShiftDialog({
                  shift,
                  offline,
                  onClosed: () => void refresh(),
                }),
            }),
          ),
        );
      } else {
        const free = registers.some((r) => r.isActive && !r.openShift);
        replaceChildren(
          myPanel,
          h('h2', { id: 'registers-mine-title', class: 'registers-mine__title' }, 'Your register'),
          h(
            'p',
            { class: 'text-muted' },
            registers.some((r) => r.isActive)
              ? 'You have no register open. Open one to start selling here.'
              : 'This branch has no registers yet, so selling needs no shift.',
          ),
          registers.some((r) => r.isActive)
            ? createButton({
                label: 'Open a register',
                variant: 'primary',
                icon: 'wallet',
                disabled: !free,
                onClick: () => openFor(),
              })
            : null,
        );
      }
    }

    /** @param {string} [registerId] */
    function openFor(registerId) {
      const branch = currentBranch();
      if (!branch) return;
      void openOpenShiftDialog({
        branch,
        registers,
        ...(registerId ? { registerId } : {}),
        onOpened: () => void refresh(),
      });
    }

    // ---- Registers at this branch -------------------------------------------
    const registerTable = createTable({
      caption: 'Registers',
      loading: true,
      rowKey: (register) => register.id,
      columns: [
        {
          key: 'name',
          header: 'Register',
          render: (register) => h('strong', null, register.name),
        },
        {
          key: 'status',
          header: 'Status',
          render: (register) => {
            if (!register.isActive)
              return createBadge({ label: 'Switched off', tone: 'neutral', dot: true });
            if (register.openShift) {
              return h(
                'span',
                { class: 'register-status' },
                createBadge({ label: 'Open', tone: 'success', dot: true }),
                h(
                  'span',
                  { class: 'text-muted' },
                  ` ${register.openShift.openedByName ?? 'Someone'} since ${when.format(new Date(register.openShift.openedAt))}`,
                ),
              );
            }
            return createBadge({ label: 'Closed', tone: 'neutral', dot: true });
          },
        },
        ...(canManage
          ? [
              {
                key: 'limit',
                header: 'Review above',
                align: /** @type {const} */ ('end'),
                render: (/** @type {import('../../core/api/resources.js').Register} */ register) =>
                  formatMoney(register.varianceLimitCents),
              },
            ]
          : []),
        {
          key: 'actions',
          header: 'Actions',
          hideHeader: true,
          align: 'end',
          render: (register) => {
            const buttons = [];
            if (canOperate && register.isActive && !register.openShift && !mine) {
              buttons.push(
                createButton({
                  label: `Open ${register.name}`,
                  size: 'sm',
                  variant: 'primary',
                  onClick: () => openFor(register.id),
                }),
              );
            }
            if (canManage && register.openShift) {
              const shiftId = register.openShift.id;
              buttons.push(
                createButton({
                  label: `See ${register.name}`,
                  size: 'sm',
                  onClick: () =>
                    void openShiftDetailDialog({
                      shiftId,
                      registerName: register.name,
                      canManage,
                      onChanged: () => void refresh(),
                    }),
                }),
                createButton({
                  label: `Cash in or out on ${register.name}`,
                  size: 'sm',
                  onClick: () => {
                    const branch = currentBranch();
                    if (!branch || !register.openShift) return;
                    void openCashMovementDialog({
                      shift: stubShift(register, register.openShift, branch),
                      canApprove: true,
                      onRecorded: () => void refresh(),
                    });
                  },
                }),
              );
              if (mine?.id !== shiftId) {
                buttons.push(
                  createButton({
                    label: `Close ${register.name} for them`,
                    size: 'sm',
                    onClick: () => void forceClose(register),
                  }),
                );
              }
            }
            if (canManage) {
              buttons.push(
                createButton({
                  label: `Edit ${register.name}`,
                  size: 'sm',
                  variant: 'ghost',
                  icon: 'pencil',
                  iconOnly: true,
                  onClick: () => {
                    const branch = currentBranch();
                    if (branch)
                      void openRegisterDialog({ branch, register, onSaved: () => void refresh() });
                  },
                }),
                createButton({
                  label: register.isActive
                    ? `Switch off ${register.name}`
                    : `Switch on ${register.name}`,
                  size: 'sm',
                  variant: 'ghost',
                  onClick: () => void toggleActive(register),
                }),
              );
            }
            return h('div', { class: 'row-actions' }, buttons);
          },
        },
      ],
    });

    /**
     * The shift in the register list is a summary; dialogs that act on it only need who, when
     * and which register.
     *
     * @param {import('../../core/api/resources.js').Register} register
     * @param {NonNullable<import('../../core/api/resources.js').Register['openShift']>} openShift
     * @param {{ id: string, name: string }} branch
     * @returns {import('../../core/api/resources.js').Shift}
     */
    function stubShift(register, openShift, branch) {
      return {
        id: openShift.id,
        register: { id: register.id, name: register.name },
        branch: { id: branch.id, name: branch.name },
        openedByName: openShift.openedByName,
        openedAt: openShift.openedAt,
        status: 'open',
        openingFloatCents: 0,
        closedByName: null,
        closedAt: null,
        countedCents: null,
        expectedCents: null,
        varianceCents: null,
        reviewRequired: false,
        reviewedByName: null,
        reviewedAt: null,
        reviewNote: null,
      };
    }

    /** @param {import('../../core/api/resources.js').Register} register */
    async function forceClose(register) {
      const openShift = register.openShift;
      if (!openShift) return;
      const branch = currentBranch();
      if (!branch) return;
      // The shift in the list is a summary; the dialog only needs who and when.
      void openCloseShiftDialog({
        shift: stubShift(register, openShift, branch),
        someoneElses: true,
        offline,
        onClosed: () => void refresh(),
      });
    }

    /** @param {import('../../core/api/resources.js').Register} register */
    async function toggleActive(register) {
      if (register.isActive) {
        const ok = await confirmDialog({
          title: `Switch off ${register.name}?`,
          message:
            'It can no longer be opened. If it is the last active register at this branch, selling there will no longer need an open register.',
          confirmLabel: 'Switch off',
          tone: 'danger',
        });
        if (!ok) return;
      }
      try {
        await updateRegister(register.id, { isActive: !register.isActive });
        void refresh();
      } catch (error) {
        toast.error('Could not change the register', {
          message: describeApiError(error, 'Please try again.'),
        });
      }
    }

    // ---- History ------------------------------------------------------------
    const historyTable = createTable({
      caption: 'Shift history',
      loading: true,
      rowKey: (shift) => shift.id,
      onRowClick: (shift) =>
        void openShiftDetailDialog({
          shiftId: shift.id,
          registerName: shift.register.name,
          canManage,
          onChanged: () => void refresh(),
        }),
      columns: [
        { key: 'register', header: 'Register', render: (shift) => shift.register.name },
        { key: 'by', header: 'Opened by', render: (shift) => shift.openedByName ?? '-' },
        {
          key: 'opened',
          header: 'Opened',
          render: (shift) => when.format(new Date(shift.openedAt)),
        },
        {
          key: 'closed',
          header: 'Closed',
          render: (shift) =>
            shift.closedAt
              ? when.format(new Date(shift.closedAt))
              : createBadge({ label: 'Open', tone: 'success', dot: true }),
        },
        {
          key: 'counted',
          header: 'Counted',
          align: 'end',
          render: (shift) => (shift.countedCents === null ? '-' : formatMoney(shift.countedCents)),
        },
        {
          key: 'difference',
          header: 'Difference',
          align: 'end',
          render: (shift) => {
            if (shift.varianceCents === null) return '-';
            const text = describeVariance(shift.varianceCents);
            if (!shift.reviewRequired) return text;
            return h(
              'span',
              { class: 'register-variance' },
              text,
              ' ',
              shift.reviewedAt
                ? createBadge({ label: 'Reviewed', tone: 'success' })
                : createBadge({ label: 'Needs review', tone: 'warning' }),
            );
          },
        },
      ],
    });
    const reviewFilter = createCheckbox({
      label: 'Only shifts that need a review',
      onChange: (checked) => {
        onlyReview = checked;
        historyPage = 1;
        void loadHistory();
      },
    });
    const pagination = createPagination({
      page: historyPage,
      pageSize: PAGE_SIZE,
      total: 0,
      label: 'Shift pages',
      onChange: (page) => {
        historyPage = page;
        void loadHistory();
      },
    });
    pagination.el.hidden = true;

    async function loadHistory() {
      if (!branchId) return;
      const id = ++requestId;
      const forBranch = branchId;
      historyTable.setLoading(true);
      historyTable.setEmpty(
        onlyReview
          ? {
              title: 'Nothing needs review',
              description: 'Every flagged close has been looked at.',
              icon: 'wallet',
            }
          : {
              title: 'No shifts yet',
              description: 'Shifts appear here once a register has been opened.',
              icon: 'wallet',
            },
      );
      try {
        const result = await listShifts(forBranch, {
          page: historyPage,
          pageSize: PAGE_SIZE,
          ...(onlyReview ? { needsReview: 'true' } : {}),
        });
        if (destroyed || id !== requestId) return;
        historyTable.setRows(result.items);
        pagination.update({ page: result.page, total: result.total, pageSize: PAGE_SIZE });
        pagination.el.hidden = result.total === 0;
      } catch (error) {
        if (destroyed || id !== requestId) return;
        pagination.el.hidden = true;
        historyTable.setError({
          description: describeApiError(error, 'We could not load the shift history.'),
          onRetry: () => void loadHistory(),
        });
      }
    }

    async function loadRegisters() {
      if (!branchId) return;
      const forBranch = branchId;
      registerTable.setLoading(true);
      registerTable.setEmpty({
        title: 'No registers at this branch',
        description: canManage
          ? 'Add a register to start counting cash by shift. Until you do, selling here needs no shift.'
          : 'A manager can add one. Until then, selling here needs no shift.',
        icon: 'wallet',
      });
      try {
        const [list, current] = await Promise.all([
          listRegisters(forBranch),
          canOperate ? getCurrentShift(forBranch) : Promise.resolve(null),
        ]);
        if (destroyed || forBranch !== branchId) return;
        registers = list;
        mine = current?.shift ?? null;
        registerTable.setRows(list);
        renderMine();
      } catch (error) {
        if (destroyed) return;
        registerTable.setError({
          description: describeApiError(error, 'We could not load the registers.'),
          onRetry: () => void loadRegisters(),
        });
      }
    }

    function refresh() {
      historyPage = 1;
      void loadRegisters().then(() => loadHistory());
    }

    // ---- Page ---------------------------------------------------------------
    const heading = h('p', { class: 'text-muted registers-branch' });
    const noBranch = createEmptyState({
      icon: 'store',
      title: 'No branch to show',
      description: 'You have not been given access to a branch yet.',
    });
    const page = h('div', { class: 'page' });

    const renderPage = () => {
      const branch = currentBranch();
      heading.textContent = branch ? `Registers and shifts at ${branch.name}.` : '';
      page.replaceChildren(
        createPageHeader({
          title: 'Registers',
          description: 'Open and close your till, and keep track of the cash in it.',
          actions:
            canManage && branch
              ? createButton({
                  label: 'Add register',
                  icon: 'plus',
                  variant: 'primary',
                  onClick: () => void openRegisterDialog({ branch, onSaved: () => void refresh() }),
                })
              : null,
        }),
        ...(branch
          ? [
              heading,
              myPanel,
              h('h2', { class: 'registers-section' }, 'Registers'),
              h('div', { class: 'registers-content' }, registerTable.el),
              h('h2', { class: 'registers-section' }, 'Shift history'),
              canManage ? reviewFilter.el : null,
              h('div', { class: 'registers-content' }, historyTable.el, pagination.el),
            ]
          : [noBranch]),
      );
    };

    renderPage();
    renderMine();
    refresh();

    const unsubscribe = workspace.subscribe(() => {
      const next = workspace.getState().activeBranchId;
      if (next === branchId) return;
      branchId = next;
      mine = null;
      registers = [];
      renderPage();
      refresh();
    });

    outlet.append(page);
    return () => {
      destroyed = true;
      unsubscribe();
    };
  },
};
