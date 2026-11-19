import { h } from '../../core/dom/h.js';
import { createButton } from '../../components/button/button.js';
import { createEmptyState } from '../../components/feedback/empty-state.js';
import './pages.css';

/** @type {import('../page.js').Page} */
export default {
  render(outlet, ctx) {
    const content = createEmptyState({
      icon: 'search-x',
      title: 'Page not found',
      description: `There is no page at “${ctx.path}”. It may have moved, or the link may be wrong.`,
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
