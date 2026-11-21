import { h } from '../../core/dom/h.js';
import { createButton } from '../../components/button/button.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import './pages.css';

/**
 * Shown when a signed-in member opens a screen their role does not include.
 * (The server refuses the underlying requests regardless.)
 *
 * @type {import('../page.js').Page}
 */
export default {
  render(outlet) {
    const content = createEmptyState({
      icon: 'lock',
      title: 'You do not have access to this page',
      description:
        'Your role does not include this area. If you think that is a mistake, ask the owner or a manager of your business.',
      headingLevel: 'h1',
      actions: createButton({
        label: 'Go to dashboard',
        href: '/',
        variant: 'primary',
        icon: 'arrow-left',
      }),
    });
    const heading = content.querySelector('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.setAttribute('data-page-heading', '');
    outlet.append(h('div', { class: 'page page--centered' }, content));
  },
};
