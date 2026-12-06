import { h } from '../../core/dom/h.js';
import { formatMoney } from '../../core/format/money.js';
import { createButton } from '../../components/button/button.js';
import { createModal } from '../../components/overlay/modal.js';
import '../inventory/inventory.css'; // the result list styles are shared

/**
 * Choose a loyalty reward to take off this sale. A reward is a fixed amount off the whole
 * sale for a number of points, and cannot be combined with another discount. The server
 * checks the points and works out the discount again when the sale is completed.
 *
 * @param {{
 *   customer: { name: string, loyaltyPoints?: number },
 *   rewards: import('../../core/api/resources.js').LoyaltyReward[],
 *   onPick: (reward: import('../../core/api/resources.js').LoyaltyReward) => void,
 * }} options
 * @returns {Promise<string>}
 */
export function openRewardPickerDialog({ customer, rewards, onPick }) {
  const points = customer.loyaltyPoints ?? 0;
  const list = h(
    'ul',
    { class: 'picker-results', 'aria-label': 'Rewards' },
    rewards.map((reward) => {
      const affordable = points >= reward.pointsCost;
      return h(
        'li',
        { class: 'picker-results__item' },
        h(
          'div',
          { class: 'picker-selected__name' },
          h('span', { class: 'person__name' }, reward.name),
          h(
            'span',
            { class: 'person__email' },
            affordable
              ? `${reward.pointsCost} points for ${formatMoney(reward.discountCents)} off`
              : `${reward.pointsCost} points (${reward.pointsCost - points} more needed)`,
          ),
        ),
        createButton({
          label: `Redeem ${reward.name}`,
          size: 'sm',
          variant: affordable ? 'primary' : 'secondary',
          disabled: !affordable,
          onClick: () => {
            onPick(reward);
            modal.close('picked');
          },
        }),
      );
    }),
  );
  const modal = createModal({
    title: 'Redeem a reward',
    description: `${customer.name} has ${points} points.`,
    size: 'sm',
    content: h('div', { class: 'dialog-form' }, list),
    footer: createButton({ label: 'Close', onClick: () => modal.close('cancel') }),
  });
  return modal.open();
}
