import { h, replaceChildren } from '../../core/dom/h.js';
import {
  getLoyalty,
  updateLoyaltyReward,
  updateLoyaltySettings,
} from '../../core/api/resources.js';
import { describeApiError } from '../../core/forms/api-errors.js';
import { formatMoney } from '../../core/format/money.js';
import { createBadge } from '../../components/badge/badge.js';
import { createButton, setButtonLoading } from '../../components/button/button.js';
import { createAlert } from '../../components/feedback/alert.js';
import { createErrorState } from '../../components/feedback/empty-state.js';
import { createLoadingRegion } from '../../components/feedback/skeleton.js';
import { createCheckbox } from '../../components/form/choice.js';
import { createInput } from '../../components/form/input.js';
import { createPageHeader } from '../../components/page-header/page-header.js';
import { createTable } from '../../components/table/table.js';
import { toast } from '../../components/toast/toast.js';
import '../purchases/purchases.css'; // the shared panel styles
import { openRewardDialog } from './reward-dialog.js';

/**
 * The loyalty programme: switch it on, say how fast points are earned, and set the
 * rewards customers can spend them on. Owners and managers only; the server decides.
 *
 * @type {import('../../app/page.js').Page}
 */
export default {
  render(outlet, ctx) {
    const { workspace } = ctx.services;
    let destroyed = false;
    const page = h('div', { class: 'page' });
    const backButton = createButton({
      label: 'All customers',
      icon: 'arrow-left',
      variant: 'ghost',
      size: 'sm',
      href: '/customers',
    });

    async function load() {
      replaceChildren(page, backButton, createLoadingRegion({ lines: 5, label: 'Loading' }));
      try {
        const loyalty = await getLoyalty();
        if (destroyed) return;
        draw(loyalty);
      } catch (error) {
        if (destroyed) return;
        replaceChildren(
          page,
          backButton,
          createErrorState({
            title: 'We could not load the loyalty programme',
            description: describeApiError(error, 'Check your connection and try again.'),
            onRetry: () => void load(),
          }),
        );
      }
    }

    /** @param {import('../../core/api/resources.js').Loyalty} loyalty */
    function draw(loyalty) {
      const alertSlot = h('div', { 'aria-live': 'polite' });
      const enabled = createCheckbox({
        label: 'Loyalty is switched on',
        description:
          'Customers who have joined earn points on their sales and can spend them on rewards.',
        checked: loyalty.enabled,
      });
      const rate = createInput({
        label: 'Points earned per R1 spent',
        value: String(loyalty.pointsPerRand),
        inputMode: 'numeric',
        autocomplete: 'off',
        hint: 'Worked out on what the customer pays after discounts, without VAT, rounded down.',
      });
      const save = createButton({
        label: 'Save',
        variant: 'primary',
        onClick: async () => {
          alertSlot.replaceChildren();
          const points = Number(rate.getValue().trim());
          if (!Number.isInteger(points) || points < 1 || points > 100) {
            rate.setError('Enter a whole number from 1 to 100.');
            rate.input.focus();
            return;
          }
          rate.setError(null);
          setButtonLoading(save, true);
          try {
            await updateLoyaltySettings({
              enabled: enabled.input.checked,
              pointsPerRand: points,
            });
            toast.success('Loyalty settings saved');
            void load();
          } catch (error) {
            setButtonLoading(save, false);
            alertSlot.replaceChildren(
              createAlert({ tone: 'danger', message: describeApiError(error) }),
            );
          }
        },
      });

      const table = createTable({
        caption: 'Loyalty rewards',
        rowKey: (reward) => reward.id,
        rows: loyalty.rewards,
        empty: {
          title: 'No rewards yet',
          description: 'Add a reward, for example 100 points for R10 off.',
          icon: 'gift',
        },
        columns: [
          { key: 'name', header: 'Reward', render: (reward) => reward.name },
          {
            key: 'cost',
            header: 'Points needed',
            align: 'end',
            render: (reward) => String(reward.pointsCost),
          },
          {
            key: 'value',
            header: 'Off the sale',
            align: 'end',
            render: (reward) => formatMoney(reward.discountCents),
          },
          {
            key: 'status',
            header: 'Status',
            render: (reward) =>
              reward.isActive
                ? createBadge({ label: 'Available', tone: 'success', dot: true })
                : createBadge({ label: 'Switched off', tone: 'neutral', dot: true }),
          },
          {
            key: 'actions',
            header: 'Actions',
            hideHeader: true,
            align: 'end',
            render: (reward) =>
              h(
                'div',
                { class: 'row-actions' },
                createButton({
                  label: `Edit ${reward.name}`,
                  size: 'sm',
                  onClick: () => void openRewardDialog({ reward, onSaved: () => void load() }),
                }),
                createButton({
                  label: reward.isActive ? `Switch off ${reward.name}` : `Switch on ${reward.name}`,
                  size: 'sm',
                  variant: 'ghost',
                  onClick: async () => {
                    try {
                      await updateLoyaltyReward(reward.id, { isActive: !reward.isActive });
                      void load();
                    } catch (error) {
                      alertSlot.replaceChildren(
                        createAlert({ tone: 'danger', message: describeApiError(error) }),
                      );
                    }
                  },
                }),
              ),
          },
        ],
      });

      replaceChildren(
        page,
        backButton,
        createPageHeader({
          title: 'Loyalty programme',
          description: 'Reward customers who come back. A sale never needs a customer.',
          actions: loyalty.enabled
            ? createBadge({ label: 'On', tone: 'success', dot: true })
            : createBadge({ label: 'Off', tone: 'neutral', dot: true }),
        }),
        alertSlot,
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'ly-settings' },
          h('h2', { id: 'ly-settings', class: 'po-panel__title' }, 'Earning points'),
          h('div', { class: 'dialog-form' }, enabled.el, rate.el, h('div', null, save)),
        ),
        h(
          'section',
          { class: 'surface po-panel', 'aria-labelledby': 'ly-rewards' },
          h(
            'div',
            { class: 'row-actions' },
            h('h2', { id: 'ly-rewards', class: 'po-panel__title' }, 'Rewards'),
            createButton({
              label: 'Add reward',
              icon: 'plus',
              onClick: () => void openRewardDialog({ onSaved: () => void load() }),
            }),
          ),
          table.el,
          h(
            'p',
            { class: 'text-muted' },
            'A reward takes a fixed amount off the whole sale and cannot be combined with another discount. Points spent on a reward are not given back if the sale is refunded.',
          ),
        ),
      );
    }

    if (!workspace.can('loyalty.manage')) {
      replaceChildren(
        page,
        backButton,
        createErrorState({
          title: 'Only an owner or manager can change loyalty',
          description: 'Ask one of them if you need something changed.',
        }),
      );
    } else void load();

    outlet.append(page);
    return () => {
      destroyed = true;
    };
  },
};
